import { Fragment, useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { MoreIcon, TrashIcon, UploadIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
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
import { User, isAdmin } from '@/shared/types/user'
import { dateGroup } from '@/features/nct/nct'
import { MarkingFileSummary, markingApi } from './markingApi'
import { MarkingTab, fileAttention, fileMatches, fileProgress, fileState, fileTab } from './markingList'
import '@/shared/styles/list-page.css'
// Список устроен как список партий NTIN — те же классы .nct-* (группы, полоски, чипы, ширины столбцов).
import '@/features/nct/nct.css'
import './MarkingPage.css'

type Tab = 'all' | MarkingTab

const subtitle = 'Excel поставщика → таблица для загрузки на m-ark.asia'

// Маркировки: загруженные файлы (общие для всех, у кого есть раздел) с ходом работы и загрузка нового.
export function MarkingListPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<MarkingFileSummary[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришёл список и ошибка разбора — сообщения под шапкой; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Tab>('all')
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
    if (!(await ask({ title: `Удалить файл «${item.name}»?`, action: 'Удалить файл', danger: true, text: 'Таблица с ответами пропадёт — вернуть её будет нельзя.' }))) return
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

  const counts: Record<Tab, number> = { all: items.length, action: 0, ready: 0, exported: 0 }
  for (const item of items) counts[fileTab(item)]++
  const visible = items.filter((item) => (tab === 'all' || fileTab(item) === tab) && fileMatches(item, query))
  // Пустой список — зона загрузки вместо таблицы (кнопки в шапке нет).
  const empty = !loading && !loadError && items.length === 0
  const now = new Date()
  // Кнопки «Загрузить файл» сразу открывают окно выбора файла.
  const pick = () => fileInput.current?.click()

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page nct-page mk-page">
      <PageHead title="Маркировки" subtitle={subtitle}
        actions={(isAdmin(user) || !empty) && <>
          {isAdmin(user) && <Button variant="secondary" onClick={() => navigate(paths.markingDecisions)}>Решения маркировок</Button>}
          {isAdmin(user) && <Button variant="secondary" onClick={() => navigate(paths.markingRules)}>Правила маркировок</Button>}
          {!empty && <Button className="with-icon" icon={<UploadIcon />} onClick={pick} loading={parsing !== ''} loadingText="Разбираем файл…">Загрузить файл</Button>}
        </>} />
      {/* Поле для кнопки в шапке; у пустого экрана своё — в зоне загрузки. Значение сбрасывается — тот же файл можно выбрать снова. */}
      {!empty && <input ref={fileInput} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={(event) => {
        const upload = event.target.files?.[0]
        event.target.value = ''
        if (upload) void create(upload)
      }} />}
      {loadError && <Alert>{loadError}</Alert>}
      {parseError && <Alert onClose={() => setParseError('')}>{parseError}</Alert>}
      {parsing && <p className="mk-status-line" role="status">Разбираем файл «{parsing}»: словарь и ИИ подбирают значения — это может занять до двух минут</p>}
      {/* Пустой список — зона загрузки, как в сметах. */}
      {empty ? <DropZone accept=".xlsx,.xls" disabled={parsing !== ''} label="Excel поставщика" onFile={(upload) => void create(upload)}
          title={parsing ? 'Разбираем файл…' : 'Перетащите Excel поставщика сюда'}
          hint="или нажмите, чтобы выбрать файл .xlsx или .xls"
          steps={['Словарь и ИИ подставят значения из списков m-ark.asia', 'Ответьте на вопросы, ИИ проверит таблицу', 'Готовую таблицу скопируйте для загрузки на сайт']} />
        // Первая загрузка — только строка статуса: таблица с поиском не мелькает перед зоной загрузки.
        : loading && items.length === 0 ? <p className="mk-status-line" role="status">Загружаем…</p>
        : <>
          <div className="dir-toolbar nct-list-toolbar">
            <SearchField className="nct-list-search" value={query} onChange={setQuery} label="Поиск файлов" placeholder="Имя файла" />
            <Segmented role="radiogroup" label="Файлы" value={tab} onChange={setTab} options={[
              { value: 'all', label: 'Все', count: counts.all },
              { value: 'action', label: 'Нужно действие', count: counts.action, countTone: counts.action > 0 ? 'error' : undefined },
              { value: 'ready', label: 'Готово к вставке', count: counts.ready },
              { value: 'exported', label: 'Выгружено', count: counts.exported },
            ]} />
          </div>
          <section className="card nct-card nct-list" aria-label="Файлы">
            <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
              <table className="sheet dir-table tall nct-batches">
                <thead><tr>
                  <th>Файл</th>
                  <th className="nct-progress-col">Ход работы</th>
                  <th className="nct-attention-col">Внимание</th>
                  <th className="nct-state-col">Статус</th>
                  <th className="nct-who-col">Загрузил</th>
                  <th className="nct-menu-col" aria-label="Действия" />
                </tr></thead>
                <tbody>
                  {visible.length === 0 ? <EmptyRow colSpan={6}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                    : visible.map((item, index) => {
                      // Подзаголовок «Сегодня / Вчера / Ранее» — перед первым файлом группы (файлы приходят новыми сверху).
                      const group = dateGroup(item.createdAt, now)
                      const head = index === 0 || dateGroup(visible[index - 1].createdAt, now) !== group
                      const state = fileState(item)
                      const attention = fileAttention(item)
                      const rows = `${item.rows} ${plural(item.rows, 'строка', 'строки', 'строк')}`
                      return <Fragment key={item.id}>
                        {head && <tr className="nct-group"><td colSpan={6}>{group}</td></tr>}
                        <tr onClick={() => navigate(paths.marking(item.id))}>
                          <td>
                            <Link className="nct-batch-name" href={paths.marking(item.id)} onClick={(event) => event.stopPropagation()}>{item.name}</Link>
                            <span className="nct-sub">{item.sheet ? `лист «${item.sheet}» · ${rows}` : rows}</span>
                          </td>
                          <td className="nct-progress-col">
                            <ol className="nct-progress">
                              {fileProgress(item).map((stage) => <li key={stage.label}>
                                <ProgressBar value={stage.value} max={stage.max} tone={stage.tone} label={stage.label} />
                                <span>{stage.label}</span>
                              </li>)}
                            </ol>
                          </td>
                          <td className="nct-attention-col">
                            {attention.length === 0 ? <span className="dir-none">Всё в порядке</span>
                              : <div className="nct-attention">{attention.map((chip) => <span key={chip.label} className={`chip ${chip.tone}`}>{chip.label}</span>)}</div>}
                          </td>
                          <td className="nct-state-col"><span className={`badge ${state.tone}`}>{state.label}</span></td>
                          <td className="nct-who-col"><span>{item.createdByName || '—'}</span><span className="nct-sub"><time dateTime={item.createdAt}>{createdText(item.createdAt, now)}</time></span></td>
                          {/* Меню в портале: щелчки по нему всплывают по дереву React до строки — не открывать файл. */}
                          <td className="nct-menu-col" onClick={(event) => event.stopPropagation()}>
                            <RowMenu disabled={removing !== 0} loading={removing === item.id} onRemove={() => void remove(item)} />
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
  </main>
}

// «17.11, 14:20»; прошлый год — с годом (как в списке партий NTIN).
function createdText(iso: string, now: Date) {
  if (!iso) return ''
  const date = new Date(iso)
  const day = date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? { day: '2-digit', month: '2-digit' } : undefined)
  return `${day}, ${formatRuTime(date)}`
}

// Меню «···» файла: одно действие — удаление.
function RowMenu({ disabled, loading, onRemove }: { disabled: boolean; loading: boolean; onRemove: () => void }) {
  const menu = usePopover()
  return <>
    <button type="button" ref={menu.anchor} className="icon-button sm ghost" data-tip="Действия с файлом" aria-label="Действия с файлом"
      aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} aria-busy={loading || undefined} onClick={menu.toggle}>
      {loading ? <span className="spinner" aria-hidden="true" /> : <MoreIcon />}
    </button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" label="Действия с файлом">
      <MenuItem danger icon={<TrashIcon size={16} />} onClick={onRemove}>Удалить файл</MenuItem>
    </Menu>
  </>
}
