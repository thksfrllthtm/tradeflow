import { ChangeEvent, FormEvent, useEffect, useId, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, FileButton, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, TrashIcon } from '@/shared/components/icons'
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
import { User, isAdmin } from '@/shared/types/user'
import { MarkingFileSummary, markingApi } from './markingApi'
import { OrderStatus, STAGE_TITLES, STATUSES, currentStage, orderAttention, orderCounts, orderMatches, orderStages, orderStatus, stageDone, stageText } from './markingList'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

type Tab = 'all' | Exclude<OrderStatus, 'work'>

const subtitle = 'Excel поставщика → таблица для загрузки на m-ark.asia'
const PAGE_SIZE = 25
const isExcel = (upload: File) => /\.xlsx?$/i.test(upload.name)

// Маркировки: заказы (сотрудник видит свои, администратор — все) с ходом работы по пяти этапам и создание нового.
export function MarkingListPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<MarkingFileSummary[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришёл список — сообщение под шапкой; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [page, setPage] = useState(1)
  // Окно «Создать заказ»: null — закрыто; file — уже выбранный в зоне загрузки файл.
  const [creating, setCreating] = useState<{ file?: File } | null>(null)
  // Заказ, которому указывают клиента.
  const [naming, setNaming] = useState<MarkingFileSummary | null>(null)
  const ask = useConfirm()
  const [removing, setRemoving] = useState(0)

  const load = () => markingApi.files()
    .then((list) => { setItems(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))

  useEffect(() => { void load().finally(() => setLoading(false)) }, [])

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

  // Цифры полосы и вкладок — по всем заказам; таблица — по вкладке и поиску, по 25 строк.
  const counts = orderCounts(items)
  const visible = items.filter((item) => (tab === 'all' || orderStatus(item) === tab) && orderMatches(item, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // После удаления последней строки страницы номер страницы мог выйти за край — показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const clients = [...new Set(items.map((item) => item.client).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'))
  // Пустой список — зона загрузки вместо таблицы (кнопки в шапке нет).
  const empty = !loading && !loadError && items.length === 0
  const now = new Date()
  const admin = isAdmin(user)

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Маркировки" subtitle={subtitle}
        actions={(admin || !empty) && <>
          {admin && <Button variant="secondary" onClick={() => navigate(paths.markingRules)}>Правила маркировок</Button>}
          {!empty && <Button className="with-icon" icon={<PlusIcon />} onClick={() => setCreating({})}>Создать заказ на маркировку</Button>}
        </>} />
      {loadError && <Alert>{loadError}</Alert>}
      {/* Пустой список — зона загрузки, как в сметах; файл из неё открывает окно заказа — остаётся указать клиента. */}
      {empty ? <DropZone accept=".xlsx,.xls" label="Excel поставщика" onFile={(upload) => setCreating({ file: upload })}
          title="Перетащите Excel поставщика сюда"
          hint="или нажмите, чтобы выбрать файл .xlsx или .xls"
          steps={['Словарь и ИИ подставят значения из списков m-ark.asia', 'Ответьте на вопросы, ИИ проверит таблицу', 'Готовую таблицу скопируйте для загрузки на сайт']} />
        // Первая загрузка — только «Загружаем…»: таблица с поиском не мелькает перед зоной загрузки.
        : loading && items.length === 0 ? <p className="loading-text">Загружаем…</p>
        : <>
          <div className="card mkl-totals">
            <p><b>{counts.all}</b> всего заказов</p>
            <p><b className={counts.action > 0 ? 'warn' : undefined}>{counts.action}</b> нужно действие</p>
            <p><b className={counts.waiting > 0 ? 'error' : undefined}>{counts.waiting}</b> {plural(counts.waiting, 'строка ждёт', 'строки ждут', 'строк ждут')} ответа</p>
            <p><b className="ok">{counts.done}</b> маркировки получены</p>
          </div>
          <section className="card mkl-card" aria-label="Заказы">
            <div className="mkl-card-head">
              <Segmented role="radiogroup" label="Заказы" value={tab} onChange={(value) => { setTab(value); setPage(1) }} options={[
                { value: 'all', label: 'Все', count: counts.all },
                { value: 'action', label: 'Нужно действие', count: counts.action, countTone: counts.action > 0 ? 'error' : undefined },
                { value: 'moderation', label: 'На модерации', count: counts.moderation },
                { value: 'done', label: 'Маркировки получены', count: counts.done },
              ]} />
              <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск заказов" placeholder="Клиент или имя файла" />
            </div>
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className="sheet dir-table tall mkl-table">
                <thead><tr>
                  <th className="mkl-num-col">№</th>
                  <th className="mkl-client-col">Клиент</th>
                  <th>Файл</th>
                  <th className="mkl-stages-col">
                    <span className="mkl-stages-caption">Ход работы — 5 этапов, слева направо</span>
                    <ol className="mkl-stages">{STAGE_TITLES.map((title) => <li key={title}>{title}</li>)}</ol>
                  </th>
                  <th className="mkl-attention-col">Внимание</th>
                  <th className="mkl-state-col">Статус</th>
                  <th className="mkl-menu-col" aria-label="Удаление" />
                </tr></thead>
                <tbody>
                  {shown.length === 0 ? <EmptyRow colSpan={7}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                    : shown.map((item, index) => {
                      const state = STATUSES[orderStatus(item)]
                      const attention = orderAttention(item)
                      const sub = [item.sheet && `лист «${item.sheet}»`, `${item.rows} ${plural(item.rows, 'строка', 'строки', 'строк')}`,
                        createdText(item.createdAt, now), admin && item.createdByName].filter(Boolean).join(' · ')
                      return <tr key={item.id} onClick={() => navigate(paths.marking(item.id))}>
                        <td className="mkl-num-col">{offset + index + 1}</td>
                        <td className="mkl-client-col">
                          {item.client ? <span className="mkl-client">{item.client}</span> : <>
                            <span className="mkl-sub">Клиент не указан</span>
                            <button type="button" className="button-link" onClick={(event) => { event.stopPropagation(); setNaming(item) }}>Указать клиента</button>
                          </>}
                        </td>
                        <td className="mkl-file-col">
                          <Link className="mkl-name" href={paths.marking(item.id)} onClick={(event) => event.stopPropagation()}>{item.name}</Link>
                          <span className="mkl-sub">{sub}</span>
                        </td>
                        <td className="mkl-stages-col"><Stages item={item} /></td>
                        <td className="mkl-attention-col">
                          {attention.length === 0 ? <span className="dir-none">Всё в порядке</span>
                            : <div className="mkl-attention">{attention.map((chip) => <span key={chip.label} className="chip warn" data-tip={chip.tip}>{chip.label}</span>)}</div>}
                        </td>
                        <td className="mkl-state-col"><span className={`badge ${state.tone}`}>{state.label}</span><span className="mkl-sub">{stageText(item)}</span></td>
                        {/* Щелчок рядом с кнопкой не открывает файл. */}
                        <td className="mkl-menu-col" onClick={(event) => event.stopPropagation()}>
                          <IconButton size="sm" tone="danger" className="ghost" label="Удалить заказ" disabled={removing !== 0} loading={removing === item.id}
                            onClick={() => void remove(item)}><TrashIcon /></IconButton>
                        </td>
                      </tr>
                    })}
                </tbody>
              </table>
            </div>
            <div className="mkl-foot">
              <span className="mkl-shown">Показано <b>{shown.length}</b> из {visible.length}</span>
              <ul className="mkl-legend">
                <li><span className="mkl-dot done"><CheckIcon size={12} /></span>этап пройден</li>
                <li><span className="mkl-dot current" />идёт сейчас</li>
                <li><span className="mkl-dot" />ещё не начат</li>
              </ul>
              <Pager page={current} pages={pages} onPage={setPage} />
            </div>
          </section>
        </>}
    </section>
    {creating && <CreateOrderModal clients={clients} initialFile={creating.file} onClose={() => setCreating(null)} />}
    {naming && <ClientModal item={naming} clients={clients} onClose={() => setNaming(null)}
      onSaved={(client) => { setItems((list) => list.map((item) => (item.id === naming.id ? { ...item, client } : item))); setNaming(null) }} />}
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

// Пять этапов в ряд: пройденные — зелёные с галочкой, текущий (первый незавершённый) — с остатком, дальше — серые.
function Stages({ item }: { item: MarkingFileSummary }) {
  const stages = orderStages(item)
  const now = currentStage(stages)
  return <ol className="mkl-stages">
    {stages.map((stage, index) => {
      const done = stageDone(stage)
      const state = done ? 'done' : index === now ? 'current' : 'todo'
      return <li key={index} className={state}>
        <span className="mkl-stage-line">
          <span className={`mkl-dot ${state}`}>{done ? <CheckIcon size={12} /> : index + 1}</span>
          <ProgressBar value={stage.done} max={stage.total} tone={done ? 'ok' : undefined} label={`${STAGE_TITLES[index]}: ${stage.done}/${stage.total}`} />
        </span>
        {/* Остаток — с переносом на свою строку, если не помещается рядом со счётчиком: на соседний этап не наезжает. */}
        <span className="mkl-stage-count"><span>{stage.done}/{stage.total}</span>
          {state === 'current' && (stage.done === 0 ? <em className="mkl-idle">не начато</em> : <em>осталось {stage.total - stage.done}</em>)}</span>
      </li>
    })}
  </ol>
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

// Поле «Клиент» с подсказками из уже введённых клиентов (системный datalist).
function ClientField({ value, onChange, clients, disabled }: { value: string; onChange: (value: string) => void; clients: string[]; disabled?: boolean }) {
  const listId = useId()
  return <label className="mkl-field"><span>Клиент</span>
    <input value={value} list={listId} required maxLength={200} autoFocus disabled={disabled} onChange={(event) => onChange(event.target.value)} />
    <datalist id={listId}>{clients.map((client) => <option key={client} value={client} />)}</datalist>
  </label>
}

// Окно нового заказа: клиент и Excel. Во время разбора окно не закрывается; ошибка — в окне, введённое остаётся.
function CreateOrderModal({ clients, initialFile, onClose }: { clients: string[]; initialFile?: File; onClose: () => void }) {
  const [client, setClient] = useState('')
  const [file, setFile] = useState<File | null>(initialFile && isExcel(initialFile) ? initialFile : null)
  const [error, setError] = useState(initialFile && !isExcel(initialFile) ? 'Нужен файл Excel .xlsx или .xls' : '')
  const [busy, setBusy] = useState(false)
  const ready = client.trim() !== '' && file !== null

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const upload = event.target.files?.[0]
    // Значение сбрасывается — тот же файл можно выбрать снова.
    event.target.value = ''
    if (!upload) return
    if (!isExcel(upload)) { setError('Нужен файл Excel .xlsx или .xls'); return }
    setFile(upload); setError('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!file || !client.trim() || busy) return
    setBusy(true); setError('')
    try {
      const created = await markingApi.createFile(file, client.trim())
      navigate(paths.marking(created.id))
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  const close = busy ? () => undefined : onClose
  return <Modal title="Создать заказ на маркировку" width={480} className={busy ? 'mkl-modal mkl-busy' : 'mkl-modal'} onClose={close}
    footer={<>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Отмена</Button>
      <Button type="submit" form="mkl-create-form" disabled={!ready} loading={busy} loadingText="Разбираем файл…">Создать заказ</Button>
    </>}>
    <form id="mkl-create-form" className="mkl-form" onSubmit={(event) => void submit(event)}>
      <ClientField value={client} onChange={setClient} clients={clients} disabled={busy} />
      <div className="mkl-field"><span>Файл Excel</span>
        <div className="mkl-file">
          <FileButton accept=".xlsx,.xls" label="Excel поставщика" disabled={busy} onChange={pick}>{file ? 'Другой файл' : 'Выбрать файл'}</FileButton>
          {file && <span className="mkl-file-name">{file.name}</span>}
        </div>
      </div>
      {busy && <p className="mkl-note" role="status">Разбираем файл «{file?.name}»: словарь и ИИ подбирают значения — это может занять до двух минут</p>}
      {error && <Alert>{error}</Alert>}
    </form>
  </Modal>
}

// Окно «Указать клиента» у заказа без клиента.
function ClientModal({ item, clients, onClose, onSaved }: { item: MarkingFileSummary; clients: string[]; onClose: () => void; onSaved: (client: string) => void }) {
  const [client, setClient] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const value = client.trim()
    if (!value || busy) return
    setBusy(true); setError('')
    try {
      await markingApi.setClient(item.id, value)
      onSaved(value)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  return <Modal title="Указать клиента" width={440} className={busy ? 'mkl-modal mkl-busy' : 'mkl-modal'} onClose={busy ? () => undefined : onClose}
    footer={<>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Отмена</Button>
      <Button type="submit" form="mkl-client-form" disabled={client.trim() === ''} loading={busy}>Сохранить</Button>
    </>}>
    <form id="mkl-client-form" className="mkl-form" onSubmit={(event) => void submit(event)}>
      <ClientField value={client} onChange={setClient} clients={clients} disabled={busy} />
      {error && <Alert>{error}</Alert>}
    </form>
  </Modal>
}
