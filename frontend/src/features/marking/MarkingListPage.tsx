import { Fragment, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { EmptyRow, EmptyState } from '@/shared/components/EmptyState/EmptyState'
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
import { User } from '@/shared/types/user'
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
  // Не пришёл список — сообщение над таблицей; ошибка удаления — тостом; ошибка разбора — над зоной загрузки.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [importing, setImporting] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [parseError, setParseError] = useState('')
  const ask = useConfirm()
  const [removing, setRemoving] = useState(0)

  const load = () => markingApi.files()
    .then((list) => { setItems(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))

  useEffect(() => { void load().finally(() => setLoading(false)) }, [])

  async function create(upload: File) {
    if (!/\.xlsx?$/i.test(upload.name)) { setParseError('Нужен файл Excel .xlsx или .xls'); return }
    setParsing(true); setParseError('')
    try {
      const created = await markingApi.createFile(upload)
      navigate(paths.marking(created.id))
    } catch (reason) {
      setParseError(errorMessage(reason))
      setParsing(false)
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
  // Пустой список — экран «Файлов пока нет» с главной кнопкой вместо таблицы (кнопка в шапке не дублируется).
  const empty = !loading && !loadError && items.length === 0
  const now = new Date()

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page nct-page mk-page">
      <PageHead title={importing ? 'Новый файл' : 'Маркировки'} subtitle={subtitle}
        back={importing ? <BackLink onClick={() => { if (!parsing) { setImporting(false); setParseError('') } }}>Назад к файлам</BackLink> : undefined}
        actions={!importing && !empty ? <button type="button" className="with-icon" onClick={() => setImporting(true)}><UploadIcon />Загрузить файл</button> : undefined} />
      {loadError && !importing && <Alert>{loadError}</Alert>}
      {importing ? <>
        {parseError && <Alert onClose={() => setParseError('')}>{parseError}</Alert>}
        <DropZone accept=".xlsx,.xls" label="Excel поставщика" onFile={(upload) => void create(upload)} disabled={parsing}
          title={parsing ? 'Разбираем файл…' : 'Excel поставщика'}
          hint={parsing ? 'Словарь и ИИ подбирают значения — это может занять до двух минут' : 'Перетащите файл .xlsx / .xls или нажмите'}
          steps={parsing ? undefined : ['Словарь и ИИ подставят значения из списков m-ark.asia', 'Вы заполните в таблице ячейки, где программа не уверена', 'Скачаете готовую таблицу Excel']} />
      </>
        : empty ? <EmptyState icon={<UploadIcon size={20} />} title="Файлов пока нет"
          text="Загрузите Excel поставщика: словарь и ИИ подставят значения из списков m-ark.asia."
          action={<button type="button" onClick={() => setImporting(true)}>Загрузить файл</button>} />
        // Первая загрузка — только строка статуса: таблица с поиском не мелькает перед «Файлов пока нет».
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
