import { useEffect, useRef, useState } from 'react'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ChevronLeftIcon, ChevronRightIcon, DocumentIcon, PlusIcon, RestoreIcon, TrashIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, pageOf, pageParam, parseRoute, paths, useQueryParams, useRefresh, useSearch } from '@/shared/router/router'
import { canMarkingRules, User, isAdmin, onlyMarking, onlyShipments } from '@/shared/types/user'
import { CargoOrders } from './CargoOrders'
import { ClientDialog } from './ClientDialog'
import { MarkingFileSummary, markingApi } from './markingApi'
import { OrderScope, OrderStage, STAGE_TITLES, hasStep, orderBadge, orderDraft, orderInScope, orderMatches, orderNotes, orderStages, orderSteps, orderTakeable, pollParsing, rememberList, scopeCounts, stageDetails, stepStages, turnSteps } from './markingList'
import '@/shared/styles/drawer.css'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

// PAGE_SIZE, createdText, percent и Pager — общие с «Приёмкой» (AcceptancePage), Stages и stageTitle — со списком логиста (CargoOrders).
export const PAGE_SIZE = 25
const SCOPES: OrderScope[] = ['mine', 'free', 'all']

// Маркировки: логистике (cargo) — свой список (CargoOrders), остальным — OrdersPage.
export function MarkingListPage(props: { user: User; onLogout: () => void }) {
  // Выбор в списке живёт в адресе (useQueryParams); адрес запоминается — «Все заказы» из заказа вернёт сюда же (listPath).
  // Адрес уже другой (открывают заказ) — это не выбор в списке, запоминать нечего.
  const search = useSearch()
  useEffect(() => {
    const route = parseRoute(window.location.pathname)
    if (route?.page === 'marking' && route.fileId === null) rememberList(search)
  }, [search])
  return onlyShipments(props.user) ? <CargoOrders {...props} /> : <OrdersPage {...props} />
}

// Заказы (сотрудник видит свои, администратор — все) с колонками этапов и создание нового.
// В шапке карточки — «Ваш ход»: шаги зрителя по заказам списка (плашка — фильтр); вкладок статусов нет.
// Импортеру и администратору — ещё список «Мои / Свободные / Все» (выпадающее поле) и выбор в столбце «Импортер» (кто ведёт заказ).
function OrdersPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const admin = isAdmin(user)
  const staff = admin || user.role === 'importer'
  // Столбец «Импортёр» — ещё и у поставщика (импортёра он выбирает при создании заказа) и клиента: просто название.
  const showImporter = staff || user.role === 'supplier' || user.role === 'client'
  const [items, setItems] = useState<MarkingFileSummary[]>([])
  // Чьи заказы (?scope=), плашка «Ваш ход» (?step= — имя шага; пусто — все заказы списка), поиск (?q=) и страница (?page=) —
  // в адресе: переживают обновление страницы.
  const [params, setParams] = useQueryParams()
  const scope: OrderScope = SCOPES.find((value) => value === params.get('scope')) ?? (admin ? 'all' : 'mine')
  const query = params.get('q') ?? ''
  const step = params.get('step') ?? ''
  const page = pageOf(params)
  // Импортеры для выбора у администратора; null — ещё не пришли или запрос упал (тогда просто имя).
  const [importers, setImporters] = useState<Employee[] | null>(null)
  // Заказ, который сейчас берут, закрепляют или освобождают (0 — нет).
  const [pinning, setPinning] = useState(0)
  const [loading, setLoading] = useState(true)
  // Не пришёл список и ошибка разбора — сообщения под шапкой; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  // Имя файла, который сейчас загружается; пусто — загрузки нет.
  const [uploading, setUploading] = useState('')
  const [parseError, setParseError] = useState('')
  // Файл, для которого выбирают клиента (поставщик — и импортёра, клиент — только импортёра; ClientDialog); null — окна нет.
  const [pending, setPending] = useState<File | null>(null)
  // Заказ создаёт сам клиент: клиент заказа — он, сервер берёт его сам.
  const me = user.role === 'client' ? user : undefined
  const ask = useConfirm()
  const [removing, setRemoving] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)

  // Ответ, запрошенный раньше уже показанного, отбрасывается: запоздавший не затирает новый.
  const asked = useRef(0), shownRun = useRef(0)
  function load() {
    const run = ++asked.current
    const show = (apply: () => void) => { if (run > shownRun.current) { shownRun.current = run; apply() } }
    return markingApi.files().then((list) => show(() => { setItems(list); setLoadError('') }), (reason) => show(() => setLoadError(errorMessage(reason))))
  }

  // Первая загрузка и «Повторить».
  function reload() {
    setLoading(true); setLoadError('')
    void load().finally(() => setLoading(false))
  }
  useEffect(reload, [])
  // Уведомление ведёт на уже открытый список (navigate с refresh) — он перечитывается, без «Загружаем…».
  useRefresh(() => void load())
  useEffect(() => {
    if (admin) employeesApi.list().then((list) => setImporters(list.filter((item) => item.role === 'importer' && !item.disabled)), () => {})
  }, [admin])

  // Есть заказ, который ещё обрабатывается, — список перечитывается сам, без «Загружаем…».
  const processing = items.some((item) => item.parsing)
  useEffect(() => processing ? pollParsing(load) : undefined, [processing])

  // Выбранный файл: сначала окно — клиент заказа (клиенту не нужен: он сам), а поставщику и клиенту ещё импортёр.
  function picked(upload: File) {
    if (!/\.xlsx?$/i.test(upload.name)) { setParseError('Нужен файл Excel .xlsx или .xls'); return }
    setParseError('')
    setPending(upload)
  }

  // Страницу закрыли, пока файл загружался, — после ответа списка не запрашиваем.
  const opened = useRef(false)
  useEffect(() => { opened.current = true; return () => { opened.current = false } }, [])

  // Новый заказ сразу открывается (значения ИИ подбирает в фоне — страница заказа показывает его и пока он обрабатывается). В
  // списке, куда вернутся («Все заказы», «Назад»), он сверху: выбранный шаг, поиск, страница и «Свободные» его бы спрятали —
  // сбрасываются.
  async function create(upload: File, clientId?: number, importerId?: number) {
    setPending(null); setUploading(upload.name)
    try {
      const created = await markingApi.createFile(upload, { clientId, importerId })
      if (!opened.current) return
      // Список могли сменить, пока файл загружался, — смотрим адрес, а не значение на момент выбора файла.
      const now = new URLSearchParams(window.location.search).get('scope') ?? ''
      setParams({ step: '', q: '', page: '', scope: now === 'free' ? 'mine' : now })
      rememberList(window.location.search)
      navigate(paths.marking(created.id))
    } catch (reason) {
      setParseError(errorMessage(reason))
    }
    setUploading('')
  }

  // Список перечитывается и после ошибки: заказ могли уже взять, удалить или отправить.
  async function remove(item: MarkingFileSummary) {
    if (!(await ask({ title: 'Удалить заказ?', action: 'Удалить заказ', danger: true,
      text: `Удалятся таблица с ответами, замечания проверки${item.received > 0 ? ', исходный Excel и выданные коды маркировки' : ' и исходный Excel'} — вернуть их будет нельзя. На m-ark.asia черновики и заявки останутся.` }))) return
    setRemoving(item.id); setError('')
    try {
      await markingApi.deleteFile(item.id)
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setRemoving(0)
  }

  // Взять, закрепить или освободить заказ — и перечитать список (и после ошибки); ошибка — тостом (сообщение сервера).
  async function pin(item: MarkingFileSummary, action: () => Promise<void>) {
    setPinning(item.id); setError('')
    try {
      await action()
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setPinning(0)
  }

  // «Ваш ход» — по заказам выбранного списка; таблица — по выбранному шагу и поиску, по 25 строк.
  const scopes = scopeCounts(items, user.id)
  const scoped = staff ? items.filter((item) => orderInScope(item, scope, user.id)) : items
  // Заказ сотрудника у его клиента: клиент его не вёл и не отправляет — не черновик, действий от него не ждут.
  // Так же у импортёра заказ, который он видит из-за своих кодов (holdsCodes), а ведёт другой: править его нельзя.
  const isForeign = (item: MarkingFileSummary) => item.createdBy !== user.id
    && (onlyMarking(user) || user.role === 'importer' && item.holdsCodes && !item.free && item.importerId !== user.id)
  const turn = turnSteps(scoped, user)
  // Выбранный шаг — пока он есть в списке: сделан последний заказ с ним — фильтр снимается сам.
  const activeStep = turn.some((item) => item.name === step) ? step : ''
  // …и сам не возвращается, когда шаг появится снова (другой список, новый заказ): выбор забывается и в адресе. Пока список
  // не пришёл, шаг из адреса не трогаем: после обновления страницы он ещё найдётся.
  const staleStep = step !== '' && !activeStep && !loading && !loadError
  useEffect(() => { if (staleStep) setParams({ step: '' }) }, [staleStep])
  // Свободные заказы — тоже ход: плашка открывает их список.
  const freeTurn = staff && scope !== 'free' && scopes.free > 0
  const visible = scoped.filter((item) => (!activeStep || hasStep(item, user, activeStep)) && orderMatches(item, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // После удаления последней строки страницы номер страницы мог выйти за край — показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const now = new Date()
  // Списка ещё нет: грузится или не пришёл — без таблицы.
  const noList = items.length === 0 && (loading || loadError !== '')
  // Кнопка «Создать заказ» сразу открывает окно выбора файла.
  const pick = () => fileInput.current?.click()

  // Кто ведёт заказ. Администратору у свободных и принятых импортером заказов — выбор импортера («Свободен» — освободить);
  // импортеру у свободного — «Взять». Заказ создал сам импортёр — тоже выбор: заказ не закрепляется, а передаётся другому
  // импортёру целиком (возврат прежнему автору — такая же передача), поэтому с подтверждением и без «Свободен». Право — на сервере.
  function importerCell(item: MarkingFileSummary) {
    const own = item.importerId !== null && item.importerId === item.createdBy
    if (importers && (item.free || item.importerId !== null)) {
      // Текущий импортер выключен — всё равно виден в списке.
      const options: Pick<Employee, 'id' | 'name' | 'company'>[] = importers.some((option) => option.id === item.importerId) || item.importerId === null ? importers
        : [...importers, { id: item.importerId, name: item.importerName }]
      return <select className="sm" aria-label={`Импортёр заказа «${item.name}»`} value={item.importerId ?? ''} disabled={pinning !== 0 || item.parsing} onChange={(event) => {
          const id = Number(event.target.value), to = options.find((option) => option.id === id)
          void (async () => {
            if (own && !(await ask({ title: 'Передать заказ другому импортёру?', action: 'Передать заказ',
              text: `Заказ «${item.name}» станет заказом импортёра «${to?.company || to?.name}»: он сможет править и удалить его и отправлять коды за клиента.` }))) return
            await pin(item, () => id ? markingApi.assignFile(item.id, id) : markingApi.releaseFile(item.id))
          })()
        }}>
        {!own && <option value="">Свободен</option>}
        {options.map((option) => <option key={option.id} value={option.id}>{option.company || option.name}</option>)}
      </select>
    }
    // Две строки, как у файла: статус точкой (никто не начал — нейтральный), под ним действие-ссылка. «Свободен» — только
    // у заказа из списка «Свободные»: где брать уже нечего (у всех строк маркировка или отказ) — «—».
    if (orderTakeable(item)) return <span className="mkl-free"><span className="status-dot">Свободен</span>
      {user.role === 'importer' && <Button variant="link" className="mkl-take" loading={pinning === item.id} disabled={pinning !== 0}
        onClick={() => void pin(item, () => markingApi.takeFile(item.id))}>Взять в работу</Button>}</span>
    if (item.importerName) return <span className="mkl-client">{item.importerName}{item.importerId === user.id && <span className="dir-none"> (вы)</span>}</span>
    return <span className="dir-none">—</span>
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Маркировки"
        actions={<>
          {admin && <Button variant="secondary" onClick={() => navigate(paths.markingWarehouse)}>Склад</Button>}
          {canMarkingRules(user) && <Button variant="secondary" icon={<DocumentIcon />} onClick={() => navigate(paths.markingRules)}>Правила маркировок</Button>}
          <Button icon={<PlusIcon />} onClick={pick} loading={uploading !== ''} loadingText="Загружаем файл…">Создать заказ</Button>
        </>} />
      {/* Поле для кнопки в шапке. Значение сбрасывается — тот же файл можно выбрать снова. */}
      <input ref={fileInput} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={(event) => {
        const upload = event.target.files?.[0]
        event.target.value = ''
        if (upload) picked(upload)
      }} />
      {pending && <ClientDialog admin={admin} me={me} withImporter={me !== undefined || user.role === 'supplier'} subtitle={pending.name} action="Создать заказ" onCancel={() => setPending(null)} onPick={(client, importerId) => void create(pending, me ? undefined : client.id, importerId)} />}
      {loadError && <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={reload}>Повторить</Button>}>{loadError}</Alert>}
      {parseError && <Alert onClose={() => setParseError('')}>{parseError}</Alert>}
      {uploading && <p className="loading-text" role="status">Загружаем файл «{uploading}»: не закрывайте вкладку, пока он не загрузится</p>}
      {/* Первая загрузка — только «Загружаем…», не пришёл — только ошибка; пустой список — та же таблица без строк. */}
      {noList ? loading && <p className="loading-text">Загружаем…</p>
        : <>
          <section className="card mkl-card" aria-label="Заказы">
            <div className="mkl-card-head">
              {/* Чьи заказы в таблице (поле — только у администратора и импортёра); «Ваш ход» — что в них делать зрителю:
                  слова и цвет те же, что у плашек «Внимание» и жёлтых ячеек этапов, нажатая плашка оставляет в таблице
                  заказы с этим шагом. */}
              {staff && <select className="mkl-scope" aria-label="Список заказов" value={scope} onChange={(event) => setParams({ scope: event.target.value, page: '' })}>
                <option value="mine">Мои заказы</option>
                <option value="free">Свободные</option>
                <option value="all">Все заказы</option>
              </select>}
              {/* В «Свободных» без шагов блока нет: «ничего не нужно» рядом со ссылками «Взять в работу» спорило бы с ними. */}
              {(turn.length > 0 || scope !== 'free') && <div className="mkl-turn" role="group" aria-label="Ваш ход">
                {turn.length === 0 && !freeTurn ? <span className="mkl-turn-none">Здесь от вас ничего не нужно</span> : <>
                  <b>Ваш ход</b>
                  {turn.map((item) => <button key={item.name} type="button" className={item.name === activeStep ? 'chip-button warn active' : 'chip-button warn'} aria-pressed={item.name === activeStep}
                    onClick={() => setParams({ step: item.name === activeStep ? '' : item.name, page: '' })}>{item.name}: {item.count}</button>)}
                  {freeTurn && <button type="button" className="chip-button warn" onClick={() => setParams({ scope: 'free', step: '', page: '' })}>Свободные заказы: {scopes.free}</button>}
                </>}
              </div>}
              <SearchField className="mkl-search" value={query} onChange={(value) => setParams({ q: value, page: '' })} label="Поиск заказов" placeholder="Клиент или имя файла" />
            </div>
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className={`sheet dir-table tall mkl-table mkl-orders${showImporter && !staff ? ' mkl-importer-text' : ''}`}>
                <thead><tr>
                  <th className="mkl-num-col">№</th>
                  <th className="mkl-client-col">Клиент</th>
                  {showImporter && <th className="mkl-importer-col">Импортёр</th>}
                  <th className="mkl-file-col">Файл</th>
                  {STAGE_TITLES.map((title) => <th key={title} className="mkl-stage-col">{stageTitle(title)}</th>)}
                  <th className="mkl-attention-col">Внимание</th>
                  <th className="mkl-state-col">Статус</th>
                  <th className="mkl-menu-col" aria-label="Удаление" />
                </tr></thead>
                <tbody>
                  {shown.length === 0 ? <EmptyRow colSpan={showImporter ? 17 : 16}>{loading ? 'Загружаем…' : items.length === 0 ? 'Заказов пока нет' : scoped.length === 0 ? 'Здесь заказов нет' : undefined}</EmptyRow>
                    : shown.map((item, index) => {
                      const foreign = isForeign(item)
                      const state = orderBadge(item, foreign, orderSteps(item, user).length === 0)
                      const attention = orderNotes(item, user, foreign)
                      const gone = item.shipped > 0 || item.shippedPart > 0
                      const sub = [item.sheet && `лист «${item.sheet}»`, `${item.rows} ${plural(item.rows, 'строка', 'строки', 'строк')}`,
                        !foreign && orderDraft(item) && item.updatedAt ? `сохранено ${createdText(item.updatedAt, now)}` : createdText(item.createdAt, now)].filter(Boolean).join(' · ')
                      return <tr key={item.id} onClick={() => navigate(paths.marking(item.id))}>
                        <td className="mkl-num-col">{offset + index + 1}</td>
                        {/* Клиент заказа; нет — «—». */}
                        <td className="mkl-client-col">{item.clientName ? <span className="mkl-client">{item.clientName}</span> : <span className="dir-none">—</span>}</td>
                        {/* Щелчок по «Взять» и выбору импортера не открывает заказ (и когда они уже недоступны — идёт запрос). */}
                        {showImporter && <td className="mkl-importer-col" onClick={(event) => { if ((event.target as Element).closest('button, select')) event.stopPropagation() }}>{importerCell(item)}</td>}
                        <td className="mkl-file-col">
                          <Link className="mkl-name" href={paths.marking(item.id)} onClick={(event) => event.stopPropagation()}>{item.name}</Link>
                          <span className="mkl-sub">{sub}</span>
                        </td>
                        <Stages stages={orderStages(item)} details={stageDetails(item, foreign)} mine={stepStages(item, user)} />
                        <td className="mkl-attention-col">
                          {attention.length === 0 ? <span className="dir-none">{item.parsing ? '—' : 'Всё в порядке'}</span>
                            : <div className="mkl-attention">{attention.map((chip) => <span key={chip.label} className="badge warn" data-tip={chip.tip}>{chip.label}</span>)}</div>}
                        </td>
                        <td className="mkl-state-col"><span className={state.tone ? `badge ${state.tone}` : 'badge'}>{state.label}</span></td>
                        {/* Щелчок рядом с кнопкой не открывает файл. Удалить — администратору любой заказ, остальным свой;
                            клиенту — только пока не отправлен на модерацию; коды уже у логистики — никому (проверяет и сервер). */}
                        <td className="mkl-menu-col" onClick={(event) => event.stopPropagation()}>
                          {(admin || item.createdBy === user.id && (!onlyMarking(user) || item.sent === 0)) && <IconButton size="sm" tone="danger" className="ghost" label="Удалить заказ" title={gone ? 'Коды заказа уже отправлены' : undefined} disabled={gone || removing !== 0} loading={removing === item.id}
                            onClick={() => void remove(item)}><TrashIcon /></IconButton>}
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
          </section>
        </>}
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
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

// Заголовок этапа с мягким переносом в длинных словах: «Модери-ровано», «Отправ-лено ло-гистике» в узкой колонке (от 58px) — не
// больше трёх строк (hyphens: auto в Chrome без словаря не работает).
export const stageTitle = (title: string) => title.replace(/(Модери|созда|полу|нане|импор|Отправ|ло(?=гисти))/g, '$1\u00AD')

// Ячейки этапов (десять у заказа, четыре у логистики, до трёх у накладной в «Приёмке» — там счёт в кодах): число, под ним полоска
// и процент; подробности этапа — в подсказке.
// mine — этапы, где ход зрителя: ячейка и полоска жёлтые, в подсказке — «ваш ход» (она у всей ячейки, а не только у полоски).
export function Stages({ stages, details, mine }: { stages: OrderStage[]; details: string[]; mine?: number[] }) {
  return stages.map((stage, index) => {
    const turn = mine?.includes(index)
    const detail = turn ? `${details[index]} · ваш ход` : details[index]
    return <td key={index} className={turn ? 'mkl-stage-col mkl-stage-mine' : 'mkl-stage-col'} data-tip={turn ? detail : undefined}>
      <b className="mkl-stage-done">{formatRuNumber(stage.done)}</b>
      <ProgressBar value={stage.done} max={stage.total} label={detail} tip={detail} tone={turn ? 'warn' : 'ok'} />
      <span className="mkl-stage-pct">{percent(stage.done, stage.total)}%</span>
    </td>
  })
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
