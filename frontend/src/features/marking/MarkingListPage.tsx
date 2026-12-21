import { FormEvent, useEffect, useRef, useState } from 'react'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, TrashIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { canMarkingRules, User, isAdmin, onlyMarking, onlyShipments } from '@/shared/types/user'
import { MarkingClient, MarkingFileSummary, markingApi } from './markingApi'
import { CARGO_STAGE_TITLES, OrderScope, OrderStage, OrderStatus, STAGE_TITLES, cargoBadge, cargoStageDetails, cargoStages, orderAttention, orderBadge, orderCounts, orderDraft, orderInScope, orderMatches, orderStages, orderStatus, scopeCounts, stageDetails } from './markingList'
import '@/shared/styles/drawer.css'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

type Tab = 'all' | Exclude<OrderStatus, 'work'>

// Подзаголовок — только сотрудникам: клиенту, поставщику и логисту он ни к чему.
const subtitle = 'Excel поставщика → таблица для загрузки на m-ark.asia'
// PAGE_SIZE, createdText, percent и Pager — общие с «Приёмкой» (AcceptancePage).
export const PAGE_SIZE = 25

// Маркировки: заказы (сотрудник видит свои, администратор — все) с колонками этапов и создание нового.
// Импортеру и администратору — списки «Мои / Свободные / Все» и столбец «Импортер» (кто ведёт заказ).
// Логистике (cargo) — только чтение заказов с её строками: без создания, удаления и вкладок статусов; четыре своих этапа
// и статус приёмки вместо «Внимания» и статуса заказа.
export function MarkingListPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const admin = isAdmin(user)
  const staff = admin || user.role === 'importer'
  const cargo = user.role === 'cargo'
  const [items, setItems] = useState<MarkingFileSummary[]>([])
  const [scope, setScope] = useState<OrderScope>(admin ? 'all' : 'mine')
  // Импортеры для выбора у администратора; null — ещё не пришли или запрос упал (тогда просто имя).
  const [importers, setImporters] = useState<Employee[] | null>(null)
  // Заказ, который сейчас берут, закрепляют или освобождают (0 — нет).
  const [pinning, setPinning] = useState(0)
  const [loading, setLoading] = useState(true)
  // Не пришёл список и ошибка разбора — сообщения под шапкой; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [page, setPage] = useState(1)
  // Имя файла, который сейчас разбирается; пусто — разбора нет.
  const [parsing, setParsing] = useState('')
  const [parseError, setParseError] = useState('')
  // Файл, для которого выбирают клиента (окно «Клиент заказа»); null — окна нет.
  const [pending, setPending] = useState<File | null>(null)
  const ask = useConfirm()
  const [removing, setRemoving] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = () => markingApi.files()
    .then((list) => { setItems(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))

  useEffect(() => { void load().finally(() => setLoading(false)) }, [])
  useEffect(() => {
    if (admin) employeesApi.list().then((list) => setImporters(list.filter((item) => item.role === 'importer' && !item.disabled)), () => {})
  }, [admin])

  // Выбранный файл: клиенту — сразу на разбор (клиент заказа — он сам); остальным — сначала окно выбора клиента.
  function picked(upload: File) {
    if (!/\.xlsx?$/i.test(upload.name)) { setParseError('Нужен файл Excel .xlsx или .xls'); return }
    setParseError('')
    if (user.role === 'client') void create(upload)
    else setPending(upload)
  }

  // Новый заказ; после разбора — страница файла.
  async function create(upload: File, clientId?: number) {
    setPending(null); setParsing(upload.name)
    try {
      const created = await markingApi.createFile(upload, { clientId })
      navigate(paths.marking(created.id))
    } catch (reason) {
      setParseError(errorMessage(reason))
      setParsing('')
    }
  }

  async function remove(item: MarkingFileSummary) {
    if (!(await ask({ title: 'Удалить заказ?', action: 'Удалить заказ', danger: true,
      text: 'Удалятся таблица с ответами, замечания проверки и исходный Excel — вернуть их будет нельзя. На m-ark.asia черновики и заявки останутся.' }))) return
    setRemoving(item.id); setError('')
    try {
      await markingApi.deleteFile(item.id)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(0)
    }
  }

  // Взять, закрепить или освободить заказ — и перечитать список; ошибка — тостом (сообщение сервера).
  async function pin(item: MarkingFileSummary, action: () => Promise<void>) {
    setPinning(item.id); setError('')
    try {
      await action()
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setPinning(0)
    }
  }

  // Цифры полосы и вкладок — по заказам выбранного списка; таблица — по вкладке и поиску, по 25 строк.
  const scopes = scopeCounts(items, user.id)
  const scoped = staff ? items.filter((item) => orderInScope(item, scope, user.id)) : items
  const counts = orderCounts(scoped)
  const visible = scoped.filter((item) => (tab === 'all' || orderStatus(item) === tab) && orderMatches(item, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // После удаления последней строки страницы номер страницы мог выйти за край — показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const now = new Date()
  // Кнопка «Создать заказ на маркировку» сразу открывает окно выбора файла.
  const pick = () => fileInput.current?.click()

  // Кто ведёт заказ. Администратору у свободных и принятых импортером заказов — выбор импортера («Свободен» — освободить);
  // импортеру у свободного — «Взять».
  function importerCell(item: MarkingFileSummary) {
    if (importers && (item.free || item.importerId !== null && item.importerId !== item.createdBy)) {
      // Текущий импортер выключен — всё равно виден в списке.
      const options = importers.some((option) => option.id === item.importerId) || item.importerId === null ? importers
        : [...importers, { id: item.importerId, name: item.importerName }]
      return <select className="sm" aria-label={`Импортёр заказа «${item.name}»`} value={item.importerId ?? ''} disabled={pinning !== 0} onChange={(event) => {
          const id = Number(event.target.value)
          void pin(item, () => id ? markingApi.assignFile(item.id, id) : markingApi.releaseFile(item.id))
        }}>
        <option value="">Свободен</option>
        {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    }
    // Две строки, как у файла: статус точкой (никто не начал — нейтральный), под ним действие-ссылка.
    if (item.free) return <span className="mkl-free"><span className="status-dot">Свободен</span>
      {user.role === 'importer' && <Button variant="link" className="mkl-take" loading={pinning === item.id} disabled={pinning !== 0}
        onClick={() => void pin(item, () => markingApi.takeFile(item.id))}>Взять в работу</Button>}</span>
    if (item.importerName) return <span className="mkl-client">{item.importerName}{item.importerId === user.id && <span className="dir-none"> (вы)</span>}</span>
    return <span className="dir-none">—</span>
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Маркировки" subtitle={onlyMarking(user) || onlyShipments(user) ? undefined : subtitle}
        actions={<>
          {/* Списки «Мои / Свободные / Все» — в шапке, слева от кнопок: чьи заказы; вкладки карточки ниже — в каком они
              состоянии. Первая загрузка — без них (списка ещё нет). */}
          {staff && !(loading && items.length === 0) && <Segmented role="radiogroup" label="Списки заказов" className="mkl-scope" value={scope} onChange={(value) => { setScope(value); setPage(1) }} options={[
            { value: 'mine', label: 'Мои', count: scopes.mine },
            { value: 'free', label: 'Свободные', count: scopes.free, countTone: scopes.free > 0 ? 'warn' : undefined },
            { value: 'all', label: 'Все', count: scopes.all },
          ]} />}
          {canMarkingRules(user) && <Button variant="secondary" onClick={() => navigate(paths.markingRules)}>Правила маркировок</Button>}
          {!cargo && <Button className="with-icon" icon={<PlusIcon />} onClick={pick} loading={parsing !== ''} loadingText="Разбираем файл…">Создать заказ на маркировку</Button>}
        </>} />
      {/* Поле для кнопки в шапке. Значение сбрасывается — тот же файл можно выбрать снова. */}
      {!cargo && <input ref={fileInput} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={(event) => {
        const upload = event.target.files?.[0]
        event.target.value = ''
        if (upload) picked(upload)
      }} />}
      {pending && <ClientDialog upload={pending} onCancel={() => setPending(null)} onCreate={(clientId) => void create(pending, clientId)} />}
      {loadError && <Alert>{loadError}</Alert>}
      {parseError && <Alert onClose={() => setParseError('')}>{parseError}</Alert>}
      {parsing && <p className="loading-text" role="status">Разбираем файл «{parsing}»: словарь и ИИ подбирают значения — это может занять до двух минут</p>}
      {/* Первая загрузка — только «Загружаем…»; пустой список — та же таблица без строк. */}
      {loading && items.length === 0 ? <p className="loading-text">Загружаем…</p>
        : <>
          <section className="card mkl-card" aria-label="Заказы">
            <div className="mkl-card-head">
              {/* Логистике вкладок и строк с вопросами нет: эти цифры считаются по счётчикам, которых сервер ей не отдаёт. */}
              {!cargo && <>
                <Segmented role="radiogroup" label="Заказы" value={tab} onChange={(value) => { setTab(value); setPage(1) }} options={[
                  { value: 'all', label: 'Все', count: counts.all },
                  { value: 'action', label: 'Нужно действие', count: counts.action, countTone: counts.action > 0 ? 'error' : undefined },
                  { value: 'moderation', label: 'На модерации', count: counts.moderation },
                  { value: 'done', label: 'Маркировки получены', count: counts.done },
                ]} />
                {/* Единственная цифра, которой нет на вкладках: строки с вопросами по всем заказам списка. */}
                <p className="mkl-waiting"><b className={counts.waiting > 0 ? 'error' : undefined}>{counts.waiting}</b> {plural(counts.waiting, 'строка ждёт', 'строки ждут', 'строк ждут')} ответа</p>
              </>}
              <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск заказов" placeholder="Клиент или имя файла" />
            </div>
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className="sheet dir-table tall mkl-table">
                <thead><tr>
                  <th className="mkl-num-col">№</th>
                  <th className="mkl-client-col">Клиент</th>
                  {staff && <th className="mkl-importer-col">Импортёр</th>}
                  <th className="mkl-file-col">Файл</th>
                  {/* Мягкий перенос в длинных словах: «Модери-ровано», «Отправ-лено ло-гистике» в колонке 58px — не больше трёх строк (hyphens: auto в Chrome без словаря не работает). */}
                  {(cargo ? CARGO_STAGE_TITLES : STAGE_TITLES).map((title) => <th key={title} className="mkl-stage-col">{title.replace(/(Модери|созда|полу|нане|импор|Отправ|ло(?=гисти))/g, '$1\u00AD')}</th>)}
                  {!cargo && <th className="mkl-attention-col">Внимание</th>}
                  <th className="mkl-state-col">Статус</th>
                  {!cargo && <th className="mkl-menu-col" aria-label="Удаление" />}
                </tr></thead>
                <tbody>
                  {shown.length === 0 ? <EmptyRow colSpan={cargo ? 8 : staff ? 17 : 16}>{loading ? 'Загружаем…' : items.length === 0 ? cargo ? 'Передач от клиентов пока нет' : 'Заказов пока нет' : undefined}</EmptyRow>
                    : shown.map((item, index) => {
                      const state = cargo ? cargoBadge(item) : orderBadge(item)
                      const attention = orderAttention(item)
                      // Черновик у логистики не бывает (sent у неё — только на модерации): дата — создания заказа.
                      const sub = [item.sheet && `лист «${item.sheet}»`, `${item.rows} ${plural(item.rows, 'строка', 'строки', 'строк')}`,
                        !cargo && orderDraft(item) && item.updatedAt ? `сохранено ${createdText(item.updatedAt, now)}` : createdText(item.createdAt, now)].filter(Boolean).join(' · ')
                      return <tr key={item.id} onClick={() => navigate(paths.marking(item.id))}>
                        <td className="mkl-num-col">{offset + index + 1}</td>
                        {/* Клиент заказа; нет — «—». */}
                        <td className="mkl-client-col">{item.clientName ? <span className="mkl-client">{item.clientName}</span> : <span className="dir-none">—</span>}</td>
                        {/* Щелчок по «Взять» и выбору импортера не открывает заказ (и когда они уже недоступны — идёт запрос). */}
                        {staff && <td className="mkl-importer-col" onClick={(event) => { if ((event.target as Element).closest('button, select')) event.stopPropagation() }}>{importerCell(item)}</td>}
                        <td className="mkl-file-col">
                          <Link className="mkl-name" href={paths.marking(item.id)} onClick={(event) => event.stopPropagation()}>{item.name}</Link>
                          <span className="mkl-sub">{sub}</span>
                        </td>
                        {cargo ? <Stages stages={cargoStages(item)} details={cargoStageDetails(item)} /> : <Stages stages={orderStages(item)} details={stageDetails(item)} />}
                        {!cargo && <td className="mkl-attention-col">
                          {attention.length === 0 ? <span className="dir-none">Всё в порядке</span>
                            : <div className="mkl-attention">{attention.map((chip) => <span key={chip.label} className="badge warn" data-tip={chip.tip}>{chip.label}</span>)}</div>}
                        </td>}
                        <td className="mkl-state-col"><span className={state.tone ? `badge ${state.tone}` : 'badge'}>{state.label}</span></td>
                        {/* Щелчок рядом с кнопкой не открывает файл. Удалить — администратору любой заказ, остальным свой;
                            клиенту — только пока не отправлен на модерацию (проверяет и сервер). */}
                        {!cargo && <td className="mkl-menu-col" onClick={(event) => event.stopPropagation()}>
                          {(admin || item.createdBy === user.id && (!onlyMarking(user) || item.sent === 0)) && <IconButton size="sm" tone="danger" className="ghost" label="Удалить заказ" disabled={removing !== 0} loading={removing === item.id}
                            onClick={() => void remove(item)}><TrashIcon /></IconButton>}
                        </td>}
                      </tr>
                    })}
                </tbody>
              </table>
            </div>
            <div className="mkl-foot">
              <span className="mkl-shown">Показано <b>{shown.length}</b> из {visible.length}</span>
              <Pager page={current} pages={pages} onPage={setPage} />
            </div>
          </section>
        </>}
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}

// Окно после выбора файла (всем, кроме клиента): клиент заказа обязателен — «Создать заказ» недоступна, пока его нет.
function ClientDialog({ upload, onCancel, onCreate }: { upload: File; onCancel: () => void; onCreate: (clientId: number) => void }) {
  // null — список ещё не пришёл.
  const [clients, setClients] = useState<MarkingClient[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [clientId, setClientId] = useState('')

  useEffect(() => {
    markingApi.clients().then(setClients, (reason) => { setClients([]); setLoadError(errorMessage(reason)) })
  }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (clientId) onCreate(Number(clientId))
  }

  return <Modal title="Клиент заказа" subtitle={upload.name} onClose={onCancel} width={440}
    footer={<>
      <Button variant="secondary" onClick={onCancel}>Отмена</Button>
      <Button type="submit" form="mkl-client-form" disabled={!clientId}>Создать заказ</Button>
    </>}>
    <form id="mkl-client-form" onSubmit={submit}>
      {loadError ? <Alert>{loadError}</Alert>
        : !clients ? <p className="loading-text" role="status">Загружаем…</p>
        : clients.length === 0 ? <p>Клиентов пока нет — добавьте сотрудника с ролью «Клиент»</p>
        : <label className="drawer-field"><span>Клиент</span>
          <select value={clientId} required autoFocus onChange={(event) => setClientId(event.target.value)}>
            <option value="" disabled>Выберите</option>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
        </label>}
    </form>
  </Modal>
}

// «17.11, 14:20»; прошлый год — с годом (как в списке партий NTIN).
export function createdText(iso: string, now: Date) {
  if (!iso) return ''
  const date = new Date(iso)
  const day = date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? { day: '2-digit', month: '2-digit' } : undefined)
  return `${day}, ${formatRuTime(date)}`
}

// Процент этапа: 100 — только когда пройден целиком, начатый — не меньше 1 (315 из 316 — 99%, 1 из 316 — 1%).
export const percent = (done: number, total: number) => done <= 0 || total <= 0 ? 0 : done >= total ? 100 : Math.min(99, Math.max(1, Math.round(done / total * 100)))

// Ячейки этапов (девять у заказа, четыре у логистики): число строк, под ним полоска и процент; подробности этапа — в подсказке.
function Stages({ stages, details }: { stages: OrderStage[]; details: string[] }) {
  return stages.map((stage, index) => <td key={index} className="mkl-stage-col">
    <b className="mkl-stage-done">{stage.done}</b>
    <ProgressBar value={stage.done} max={stage.total} label={details[index]} tip={details[index]} tone="ok" />
    <span className="mkl-stage-pct">{percent(stage.done, stage.total)}%</span>
  </td>)
}

// ponytail: все номера страниц подряд; при сотнях страниц понадобится окно «1 … 4 5 6 … 40».
export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  return <nav className="mkl-pager" aria-label="Страницы">
    <IconButton size="sm" tone="ghost" label="Предыдущая страница" disabled={page === 1} onClick={() => onPage(page - 1)}><ChevronLeftIcon /></IconButton>
    {Array.from({ length: pages }, (_, index) => index + 1).map((number) => <button key={number} type="button"
      className={number === page ? 'secondary sm active' : 'secondary sm'} aria-current={number === page ? 'page' : undefined}
      onClick={() => onPage(number)}>{number}</button>)}
    <IconButton size="sm" tone="ghost" label="Следующая страница" disabled={page === pages} onClick={() => onPage(page + 1)}><ChevronRightIcon /></IconButton>
  </nav>
}
