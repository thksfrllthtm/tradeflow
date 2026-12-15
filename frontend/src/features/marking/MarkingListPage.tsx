import { useEffect, useRef, useState } from 'react'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, TrashIcon } from '@/shared/components/icons'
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
import { User, isAdmin } from '@/shared/types/user'
import { MarkingFileSummary, markingApi } from './markingApi'
import { OrderScope, OrderStatus, STAGE_TITLES, captionStage, currentStage, orderAttention, orderBadge, orderCounts, orderInScope, orderMatches, orderStages, orderStatus, processingNote, scopeCounts, stageAlerts, stageDetails, stageDone } from './markingList'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

type Tab = 'all' | Exclude<OrderStatus, 'work'>

const subtitle = 'Excel поставщика → таблица для загрузки на m-ark.asia'
const PAGE_SIZE = 25

// Маркировки: заказы (сотрудник видит свои, администратор — все) с ходом работы по трём этапам и создание нового.
// Импортеру и администратору — списки «Мои / Свободные / Все» и столбец «Импортер» (кто ведёт заказ).
export function MarkingListPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const admin = isAdmin(user)
  const staff = admin || user.role === 'importer'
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

  // Новый заказ: клиент — создавший его аккаунт, вводить нечего; после разбора — страница файла.
  async function create(upload: File) {
    if (!/\.xlsx?$/i.test(upload.name)) { setParseError('Нужен файл Excel .xlsx или .xls'); return }
    setParsing(upload.name); setParseError('')
    try {
      const created = await markingApi.createFile(upload)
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
  // Пустой список — зона загрузки вместо таблицы (кнопки в шапке нет).
  const empty = !loading && !loadError && items.length === 0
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
      return <select className="sm" aria-label={`Импортер заказа «${item.name}»`} value={item.importerId ?? ''} disabled={pinning !== 0} onChange={(event) => {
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
      <PageHead title="Маркировки" subtitle={subtitle}
        actions={(admin || !empty) && <>
          {/* Списки «Мои / Свободные / Все» — в шапке, слева от кнопок: чьи заказы; вкладки карточки ниже — в каком они
              состоянии. Пустой экран и первая загрузка — без них (списка ещё нет). */}
          {staff && !empty && !(loading && items.length === 0) && <Segmented role="radiogroup" label="Списки заказов" className="mkl-scope" value={scope} onChange={(value) => { setScope(value); setPage(1) }} options={[
            { value: 'mine', label: 'Мои', count: scopes.mine },
            { value: 'free', label: 'Свободные', count: scopes.free, countTone: scopes.free > 0 ? 'warn' : undefined },
            { value: 'all', label: 'Все', count: scopes.all },
          ]} />}
          {admin && <Button variant="secondary" onClick={() => navigate(paths.markingRules)}>Правила маркировок</Button>}
          {!empty && <Button className="with-icon" icon={<PlusIcon />} onClick={pick} loading={parsing !== ''} loadingText="Разбираем файл…">Создать заказ на маркировку</Button>}
        </>} />
      {/* Поле для кнопки в шапке; у пустого экрана своё — в зоне загрузки. Значение сбрасывается — тот же файл можно выбрать снова. */}
      {!empty && <input ref={fileInput} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={(event) => {
        const upload = event.target.files?.[0]
        event.target.value = ''
        if (upload) void create(upload)
      }} />}
      {loadError && <Alert>{loadError}</Alert>}
      {parseError && <Alert onClose={() => setParseError('')}>{parseError}</Alert>}
      {parsing && <p className="loading-text" role="status">Разбираем файл «{parsing}»: словарь и ИИ подбирают значения — это может занять до двух минут</p>}
      {/* Пустой список — зона загрузки, как в сметах. */}
      {empty ? <DropZone accept=".xlsx,.xls" disabled={parsing !== ''} label="Excel поставщика" onFile={(upload) => void create(upload)}
          title={parsing ? 'Разбираем файл…' : 'Перетащите Excel поставщика сюда'}
          hint="или нажмите, чтобы выбрать файл .xlsx или .xls"
          steps={['Словарь и ИИ подставят значения из списков m-ark.asia', 'Ответьте на вопросы, ИИ проверит таблицу', 'Готовую таблицу отправьте на модерацию']} />
        // Первая загрузка — только «Загружаем…»: таблица с поиском не мелькает перед зоной загрузки.
        : loading && items.length === 0 ? <p className="loading-text">Загружаем…</p>
        : <>
          <section className="card mkl-card" aria-label="Заказы">
            <div className="mkl-card-head">
              <Segmented role="radiogroup" label="Заказы" value={tab} onChange={(value) => { setTab(value); setPage(1) }} options={[
                { value: 'all', label: 'Все', count: counts.all },
                { value: 'action', label: 'Нужно действие', count: counts.action, countTone: counts.action > 0 ? 'error' : undefined },
                { value: 'moderation', label: 'На модерации', count: counts.moderation },
                { value: 'done', label: 'Маркировки получены', count: counts.done },
              ]} />
              {/* Единственная цифра, которой нет на вкладках: строки с вопросами по всем заказам списка. */}
              <p className="mkl-waiting"><b className={counts.waiting > 0 ? 'error' : undefined}>{counts.waiting}</b> {plural(counts.waiting, 'строка ждёт', 'строки ждут', 'строк ждут')} ответа</p>
              <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск заказов" placeholder="Клиент или имя файла" />
            </div>
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className="sheet dir-table tall mkl-table">
                <thead><tr>
                  <th className="mkl-num-col">№</th>
                  <th className="mkl-client-col">Клиент</th>
                  {staff && <th className="mkl-importer-col">Импортер</th>}
                  <th className="mkl-file-col">Файл</th>
                  <th className="mkl-stages-col">Ход работы</th>
                  <th className="mkl-attention-col">Внимание</th>
                  <th className="mkl-state-col">Статус</th>
                  <th className="mkl-menu-col" aria-label="Удаление" />
                </tr></thead>
                <tbody>
                  {shown.length === 0 ? <EmptyRow colSpan={staff ? 8 : 7}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                    : shown.map((item, index) => {
                      const state = orderBadge(item)
                      const attention = orderAttention(item)
                      const sub = [item.sheet && `лист «${item.sheet}»`, `${item.rows} ${plural(item.rows, 'строка', 'строки', 'строк')}`,
                        createdText(item.createdAt, now)].filter(Boolean).join(' · ')
                      return <tr key={item.id} onClick={() => navigate(paths.marking(item.id))}>
                        <td className="mkl-num-col">{offset + index + 1}</td>
                        {/* Клиент — аккаунт, создавший заказ; неизвестен — «—». */}
                        <td className="mkl-client-col">{item.createdByName ? <span className="mkl-client">{item.createdByName}</span> : <span className="dir-none">—</span>}</td>
                        {/* Щелчок по «Взять» и выбору импортера не открывает заказ (и когда они уже недоступны — идёт запрос). */}
                        {staff && <td className="mkl-importer-col" onClick={(event) => { if ((event.target as Element).closest('button, select')) event.stopPropagation() }}>{importerCell(item)}</td>}
                        <td className="mkl-file-col">
                          <Link className="mkl-name" href={paths.marking(item.id)} onClick={(event) => event.stopPropagation()}>{item.name}</Link>
                          <span className="mkl-sub">{sub}</span>
                        </td>
                        <td className="mkl-stages-col"><Stages item={item} /></td>
                        <td className="mkl-attention-col">
                          {attention.length === 0 ? <span className="dir-none">Всё в порядке</span>
                            : <div className="mkl-attention">{attention.map((chip) => <span key={chip.label} className="badge warn" data-tip={chip.tip}>{chip.label}</span>)}</div>}
                        </td>
                        <td className="mkl-state-col"><span className={`badge ${state.tone}`}>{state.label}</span></td>
                        {/* Щелчок рядом с кнопкой не открывает файл. Удалить — администратору любой заказ, остальным свой;
                            клиенту — только пока не отправлен на модерацию (проверяет и сервер). */}
                        <td className="mkl-menu-col" onClick={(event) => event.stopPropagation()}>
                          {(admin || item.createdBy === user.id && (user.role !== 'client' || item.sent === 0)) && <IconButton size="sm" tone="danger" className="ghost" label="Удалить заказ" disabled={removing !== 0} loading={removing === item.id}
                            onClick={() => void remove(item)}><TrashIcon /></IconButton>}
                        </td>
                      </tr>
                    })}
                </tbody>
              </table>
            </div>
            <div className="mkl-foot">
              <span className="mkl-shown">Показано <b>{shown.length}</b> из {visible.length}</span>
              <ul className="mkl-legend">
                <li><span className="progress mkl-seg done" />этап пройден</li>
                <li><span className="progress mkl-seg current" />идёт сейчас</li>
                <li><span className="progress mkl-seg" />ещё не начат</li>
              </ul>
              <Pager page={current} pages={pages} onPage={setPage} />
            </div>
          </section>
        </>}
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}

// «17.11, 14:20»; прошлый год — с годом (как в списке партий NTIN).
function createdText(iso: string, now: Date) {
  if (!iso) return ''
  const date = new Date(iso)
  const day = date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? { day: '2-digit', month: '2-digit' } : undefined)
  return `${day}, ${formatRuTime(date)}`
}

// Ход работы: полоса из шести отрезков (пройден — зелёный, текущий — с зелёной обводкой, ждёт действия человека — жёлтый,
// дальше — серые), под ней подпись одного этапа (captionStage) и заметка; подробности каждого этапа (stageDetails) — в
// подсказке и подписи отрезка.
function Stages({ item }: { item: MarkingFileSummary }) {
  const stages = orderStages(item)
  const now = currentStage(stages)
  const alerts = stageAlerts(item)
  const details = stageDetails(item)
  const states = stages.map((stage, index) => alerts[index] ? 'warn' : stageDone(stage) ? 'done' : index === now ? 'current' : 'todo')
  const caption = captionStage(stages, alerts)
  // Заметка: что ждёт действия по этапам и «на обработке: N»; жёлтая, если ждёт действия, иначе серая.
  const note = [...alerts, processingNote(item)].filter(Boolean).join(' · ')
  return <div className="mkl-progress">
    <div className="mkl-segs">
      {stages.map((stage, index) => <ProgressBar key={index} className={`mkl-seg ${states[index]}`} value={stage.done} max={stage.total}
        label={details[index]} tip={details[index]} tone={states[index] === 'done' ? 'ok' : states[index] === 'warn' ? 'warn' : undefined} />)}
    </div>
    <p className={`mkl-stage-now ${states[caption]}`}>
      <span className="mkl-stage-title">{STAGE_TITLES[caption]}</span> · <span className="mkl-stage-count">{stages[caption].done} из {stages[caption].total}</span>
    </p>
    {note && <p className={alerts.some(Boolean) ? 'mkl-stage-note warn' : 'mkl-stage-note'}>{note}</p>}
  </div>
}

// ponytail: все номера страниц подряд; при сотнях страниц понадобится окно «1 … 4 5 6 … 40».
function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  return <nav className="mkl-pager" aria-label="Страницы">
    <IconButton size="sm" tone="ghost" label="Предыдущая страница" disabled={page === 1} onClick={() => onPage(page - 1)}><ChevronLeftIcon /></IconButton>
    {Array.from({ length: pages }, (_, index) => index + 1).map((number) => <button key={number} type="button"
      className={number === page ? 'secondary sm active' : 'secondary sm'} aria-current={number === page ? 'page' : undefined}
      onClick={() => onPage(number)}>{number}</button>)}
    <IconButton size="sm" tone="ghost" label="Следующая страница" disabled={page === pages} onClick={() => onPage(page + 1)}><ChevronRightIcon /></IconButton>
  </nav>
}
