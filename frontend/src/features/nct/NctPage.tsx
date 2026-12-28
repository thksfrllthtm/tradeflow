import { ChangeEvent, Fragment, useCallback, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { FileButton } from '@/shared/components/Button/Button'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { BookIcon, MoreIcon, RestoreIcon, TrashIcon, UploadIcon } from '@/shared/components/icons'
import { EmptyRow, EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { isAdmin, User } from '@/shared/types/user'
import { InvoiceImport, xlsxAccept, xlsxError } from './InvoiceImport'
import { NctBatchSummary, nctApi } from './nctApi'
import { batchAttention, batchProgress, batchState, batchTab, dateGroup, deleteBatchQuestion } from './nct'
import { SettingsDrawer } from './SettingsDrawer'
import '@/shared/styles/list-page.css'
import './nct.css'

// Пока есть партии в работе (подбор ОКТРУ, заявки в НКТ) — список перечитывается раз в 30 с.
const poll = 30_000

type Tab = 'all' | 'action' | 'work' | 'done'

// «Получение NTIN»: партии-инвойсы с ходом работы и загрузка нового инвойса.
export function NctPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<NctBatchSummary[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришёл список — сообщение над таблицей; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  // Выбранный инвойс: с ним открыта «Новая партия» (окно «Инвойс» и лист); null — список партий.
  const [invoice, setInvoice] = useState<File | null>(null)
  const importing = invoice !== null
  const [settingsOpen, setSettingsOpen] = useState(false)
  const ask = useConfirm()
  // Партия, которая удаляется сейчас: её меню показывает спиннер, остальные недоступны.
  const [removing, setRemoving] = useState(0)
  const admin = isAdmin(user)
  // Неудачные загрузки: список не меняется, а опрос должен идти дальше — счётчик перезапускает таймер.
  const [loadFails, setLoadFails] = useState(0)

  const load = useCallback(() => nctApi.batches()
    .then((list) => { setItems(list); setUpdatedAt(new Date()); setLoadError('') })
    .catch((reason) => { setLoadError(errorMessage(reason)); setLoadFails((count) => count + 1) }), [])

  useEffect(() => { void load().finally(() => setLoading(false)) }, [load])

  // В работе — идёт подбор или есть заявки в НКТ без ответа (отклонённые без NTIN ждут человека, а не НКТ).
  const working = items.some((item) => item.waiting > 0)
  useEffect(() => {
    if (!working || importing) return
    const timer = window.setTimeout(() => void load(), poll)
    return () => window.clearTimeout(timer)
  }, [items, working, importing, load, loadFails])

  const remove = async (item: NctBatchSummary) => {
    if (!(await ask({ ...deleteBatchQuestion(item.invoiceNumber || item.name, item.sent, item.completed), action: 'Удалить партию' }))) return
    setRemoving(item.id); setError('')
    try {
      await nctApi.removeBatch(item.id)
      setItems((list) => list.filter((other) => other.id !== item.id))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(0)
    }
  }

  // «Загрузить инвойс» сразу открывает выбор файла — отдельной страницы с зоной перетаскивания нет.
  const pickInvoice = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const problem = xlsxError(file)
    setError(problem)
    if (!problem) setInvoice(file)
  }
  const uploadButton = (icon: boolean) => <FileButton variant="primary" accept={xlsxAccept} onChange={pickInvoice}>{icon && <UploadIcon />}Загрузить инвойс</FileButton>

  const counts: Record<Tab, number> = { all: items.length, action: 0, work: 0, done: 0 }
  for (const item of items) counts[batchTab(item)]++
  const needle = query.trim().toLowerCase()
  const visible = items.filter((item) => (tab === 'all' || batchTab(item) === tab)
    && (!needle || [item.invoiceNumber, item.name, item.company].some((text) => text.toLowerCase().includes(needle))))
  // Пустой список партий — экран «Партий пока нет» с главной кнопкой вместо таблицы (кнопка в шапке не дублируется).
  const empty = !loading && !loadError && items.length === 0
  const now = new Date()

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="nct" onLogout={onLogout} />
    <section className="directory-page nct-page">
      <PageHead title={importing ? 'Новая партия' : 'Получение NTIN'}
        back={importing ? <BackLink onClick={() => setInvoice(null)}>Назад к партиям</BackLink> : undefined}
        subtitle={importing ? 'Инвойс поставщика → заявки на карточки товаров в Национальном каталоге товаров: одна строка — одна заявка.'
          : 'Загрузите инвойс: система подберёт ОКТРУ, отправит заявки в Национальный каталог товаров и соберёт коды NTIN.'}
        actions={<>
          <button type="button" className="secondary with-icon" onClick={() => setSettingsOpen(true)}><BookIcon />Справочники и настройки</button>
          {!importing && !empty && uploadButton(true)}
        </>} />
      {loadError && !importing && <Alert>{loadError}</Alert>}
      {invoice ? <InvoiceImport initial={invoice} onCreated={(id) => navigate(paths.nct(id))}
        onCancel={(message) => { setInvoice(null); if (message) setError(message) }} />
        : empty ? <EmptyState icon={<UploadIcon size={20} />} title="Партий пока нет"
          text="Загрузите инвойс в Excel. Система подберёт ОКТРУ и подготовит заявки в НКТ."
          action={uploadButton(false)} />
        : <>
          <div className="dir-toolbar nct-list-toolbar">
            <SearchField className="nct-list-search" value={query} onChange={setQuery} label="Поиск партий" placeholder="Номер инвойса или компания" />
            <Segmented role="radiogroup" label="Партии" value={tab} onChange={setTab} options={[
              { value: 'all', label: 'Все', count: counts.all },
              { value: 'action', label: 'Нужно действие', count: counts.action, countTone: counts.action > 0 ? 'error' : undefined },
              { value: 'work', label: 'В работе', count: counts.work },
              { value: 'done', label: 'Готово', count: counts.done },
            ]} />
            {working && updatedAt && <span className="nct-updated"><RestoreIcon size={14} />Обновляется само, последнее обновление в {formatRuTime(updatedAt)}</span>}
          </div>
          <section className="card nct-card nct-list" aria-label="Партии">
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className="sheet dir-table tall nct-batches">
                <thead><tr>
                  <th>Инвойс</th>
                  <th className="nct-progress-col">Ход работы</th>
                  <th className="nct-attention-col">Внимание</th>
                  <th className="nct-state-col">Статус</th>
                  <th className="nct-who-col">Загрузил</th>
                  <th className="nct-menu-col" aria-label="Действия" />
                </tr></thead>
                <tbody>
                  {visible.length === 0 ? <EmptyRow colSpan={6}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                    : visible.map((item, index) => {
                      // Подзаголовок «Сегодня / Вчера / Ранее» — перед первой партией группы (партии приходят новыми сверху).
                      const group = dateGroup(item.createdAt, now)
                      const head = index === 0 || dateGroup(visible[index - 1].createdAt, now) !== group
                      return <Fragment key={item.id}>
                        {head && <tr className="nct-group"><td colSpan={6}>{group}</td></tr>}
                        <tr onClick={() => navigate(paths.nct(item.id))}>
                          <td>
                            <Link className="nct-batch-name" href={paths.nct(item.id)} onClick={(event) => event.stopPropagation()}>{item.invoiceNumber || item.name}</Link>
                            <span className="nct-sub">{item.company && `Компания ${item.company}, `}{item.rows} {plural(item.rows, 'строка', 'строки', 'строк')}</span>
                          </td>
                          <td className="nct-progress-col"><Progress item={item} /></td>
                          <td className="nct-attention-col"><Attention item={item} /></td>
                          <td className="nct-state-col"><BatchState item={item} /></td>
                          <td className="nct-who-col"><span>{item.createdByName || '—'}</span><span className="nct-sub"><time dateTime={item.createdAt}>{createdText(item.createdAt, now)}</time></span></td>
                          {/* Меню в портале: щелчки по нему всплывают по дереву React до строки — не открывать партию. */}
                          <td className="nct-menu-col" onClick={(event) => event.stopPropagation()}>
                            {/* Партию без отправленных заявок удаляет любой сотрудник раздела, отправленную — только администратор (сервер проверяет то же). */}
                            {(admin || item.sent === 0) && <RowMenu disabled={removing !== 0} loading={removing === item.id} onRemove={() => void remove(item)} />}
                          </td>
                        </tr>
                      </Fragment>
                    })}
                </tbody>
              </table>
            </div>
          </section>
        </>}
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    {settingsOpen && <SettingsDrawer canEdit={isAdmin(user)} onClose={() => setSettingsOpen(false)} />}
  </main>
}

// «17.11, 14:20»; прошлый год — с годом.
function createdText(iso: string, now: Date) {
  const date = new Date(iso)
  const day = date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? { day: '2-digit', month: '2-digit' } : undefined)
  return `${day}, ${formatRuTime(date)}`
}

// Ход работы партии: три шага подряд (ОКТРУ подтверждён → отправлено → NTIN), у каждого своя доля строк.
// Пока ОКТРУ подбирается — первый шаг «Подбор ОКТРУ»: сколько строк уже подобрано.
function Progress({ item }: { item: NctBatchSummary }) {
  const p = batchProgress(item)
  const stages: [string, number][] = [
    p.pending > 0 ? ['Подбор ОКТРУ', p.rows - p.pending] : ['ОКТРУ', p.oktru], ['Отправлено', p.sent], ['NTIN', p.ntin],
  ]
  return <ol className="nct-progress">
    {stages.map(([label, value]) => <li key={label}>
      <ProgressBar value={Math.min(value, p.rows)} max={p.rows} label={`${label}: ${value} из ${p.rows}`} />
      <span>{label} {value}/{p.rows}</span>
    </li>)}
  </ol>
}

function Attention({ item }: { item: NctBatchSummary }) {
  const list = batchAttention(item)
  if (list.length === 0) return <span className="dir-none">Всё в порядке</span>
  return <div className="nct-attention">{list.map((chip) => <span key={chip.label} className={`chip ${chip.tone}`.trim()}>{chip.label}</span>)}</div>
}

function BatchState({ item }: { item: NctBatchSummary }) {
  const state = batchState(item)
  return <span className={`badge ${state.tone}`.trim()}>{state.label}</span>
}

// Меню «···» партии: пока одно действие — удаление.
function RowMenu({ disabled, loading, onRemove }: { disabled: boolean; loading: boolean; onRemove: () => void }) {
  const menu = usePopover()
  return <>
    <button type="button" ref={menu.anchor} className="icon-button sm ghost" data-tip="Действия с партией" aria-label="Действия с партией"
      aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} aria-busy={loading || undefined} onClick={menu.toggle}>
      {loading ? <span className="spinner" aria-hidden="true" /> : <MoreIcon />}
    </button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" label="Действия с партией">
      <MenuItem danger icon={<TrashIcon size={16} />} onClick={onRemove}>Удалить партию</MenuItem>
    </Menu>
  </>
}
