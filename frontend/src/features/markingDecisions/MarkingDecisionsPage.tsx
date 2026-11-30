import { FormEvent, useEffect, useState } from 'react'
import { PlusIcon, SaveIcon } from '@/shared/components/icons'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { paths } from '@/shared/router/router'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { User } from '@/shared/types/user'
import { MarkingDecision, MarkingDecisions, markingApi } from '@/features/marking/markingApi'
import '@/shared/styles/list-page.css'
import './markingDecisions.css'

// Как NormKey на сервере: без учёта регистра, ё = е, лишние пробелы не важны.
const normKey = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

function when(iso: string) {
  if (!iso) return ''
  const date = new Date(iso)
  return `${date.toLocaleDateString('ru-RU')} ${formatRuTime(date)}`
}

type Editing = { field: string; oldSource: string; source: string; value: string }
const emptyForm = { field: '', source: '', value: '' }
const rowKey = (item: MarkingDecision) => `${item.field}\n${item.source}`

// Решения маркировок: запомненные ответы «текст из файла в поле → значение из списка m-ark.asia», общие для всех.
// Только администратор: сервер проверяет права сам, а приложение не показывает страницу остальным.
export function MarkingDecisionsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [data, setData] = useState<MarkingDecisions>({ fields: [], decisions: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [fieldFilter, setFieldFilter] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [saving, setSaving] = useState(false)
  const [savingEdit, setSavingEdit] = useState(false)
  const confirm = useConfirm()

  const load = () => markingApi.decisions().then(setData).catch((reason) => setError(errorMessage(reason))).finally(() => setLoading(false))
  useEffect(() => { void load() }, [])

  const fieldOf = (key: string) => data.fields.find((field) => field.key === key)
  // Текущее значение, которого уже нет в списке сайта, остаётся в выборе — список не перескакивает на другое.
  const optionsOf = (key: string, current = '') => {
    const options = fieldOf(key)?.options ?? []
    return current && !options.includes(current) ? [current, ...options] : options
  }

  const needle = normKey(query)
  const visible = data.decisions.filter((item) => (!fieldFilter || item.field === fieldFilter)
    && (!needle || normKey(item.source).includes(needle) || normKey(item.value).includes(needle)))

  async function saveEdit(event: FormEvent) {
    event.preventDefault()
    // Повторный Enter или двойное нажатие во время запроса — второй PUT получил бы 404 по уже изменённому тексту.
    if (!editing || savingEdit) return
    setSavingEdit(true); setError('')
    try {
      await markingApi.updateDecision(editing.field, editing.oldSource, editing.source.trim(), editing.value)
      setEditing(null)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
      // Решение уже удалили — правка не нужна, список обновляется.
      if ((reason as { status?: number }).status === 404) { setEditing(null); await load() }
    } finally {
      setSavingEdit(false)
    }
  }

  async function remove(item: MarkingDecision) {
    if (!(await confirm({ title: `Удалить решение «${item.source}» → «${item.value}»?`, action: 'Удалить', danger: true, text: 'Этот текст из файла снова будет спрашиваться.' }))) return
    setError('')
    try {
      await markingApi.deleteDecision(item.field, item.source)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function create() {
    const source = form.source.trim()
    // Сервер молча перезапишет решение для того же текста — сначала спрашиваем.
    const existing = data.decisions.find((item) => item.field === form.field && normKey(item.source) === normKey(source))
    if (existing && !(await confirm({ title: `Решение для этого текста уже есть: ${existing.value}. Заменить?`, action: 'Заменить' }))) return
    setSaving(true); setError('')
    try {
      await markingApi.saveDecision(form.field, source, form.value)
      cancelAdding()
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  function cancelAdding() { setAdding(false); setForm(emptyForm) }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page">
      <PageHead title="Решения маркировок" back={<BackLink href={paths.marking()}>Маркировки</BackLink>} subtitle="Ответы, которые программа запомнила: этот текст из файла в этом поле больше не спрашивается"
        actions={<button type="button" className="dir-add with-icon" onClick={() => setAdding(true)} disabled={loading || data.fields.length === 0}><PlusIcon />Добавить решение</button>} />
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {adding && <Drawer title="Новое решение" subtitle="Этот текст из файла в выбранном поле больше не будет спрашиваться" onClose={cancelAdding} onSubmit={() => void create()}
        footer={<>
          <button type="button" className="secondary" onClick={cancelAdding}>Отмена</button>
          <Button type="submit" loading={saving} loadingText="Сохраняем…" disabled={!form.field || !form.source.trim() || !form.value}>Добавить</Button>
        </>}>
        <div className="drawer-section">
          <label className="drawer-field"><span>Поле</span>
            <select value={form.field} onChange={(event) => setForm({ ...form, field: event.target.value, value: '' })} autoFocus>
              <option value="">Выберите поле</option>
              {data.fields.map((field) => <option key={field.key} value={field.key}>{field.title}</option>)}
            </select>
          </label>
          <label className="drawer-field"><span>Текст из файла</span><input value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} maxLength={500} /></label>
          <label className="drawer-field"><span>Значение</span>
            <select value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} disabled={!form.field}>
              <option value="">Выберите значение</option>
              {optionsOf(form.field).map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
        </div>
      </Drawer>}
      <div className="dir-toolbar">
        <SearchField className="mkd-search" value={query} onChange={setQuery} label="Поиск решений" placeholder="Текст из файла или значение" />
        <select className="mkd-filter" value={fieldFilter} onChange={(event) => setFieldFilter(event.target.value)} aria-label="Поле">
          <option value="">Все поля</option>
          {data.fields.map((field) => <option key={field.key} value={field.key}>{field.title}</option>)}
        </select>
        {!loading && <span className="dir-filter-count">{visible.length} {plural(visible.length, 'решение', 'решения', 'решений')}</span>}
      </div>
      <div className={loading && data.decisions.length > 0 ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
        <table className="sheet dir-table tall mkd-table">
          <thead><tr><th>Поле</th><th>Текст из файла</th><th>Значение</th><th>Кто запомнил</th><th>Изменено</th><th>Действия</th></tr></thead>
          <tbody>
            {visible.length === 0 ? <EmptyRow colSpan={6}>{loading ? 'Загружаем…' : data.decisions.length === 0 ? 'Решений пока нет: они появятся из ответов на вопросы в «Маркировках».' : undefined}</EmptyRow>
              : visible.map((item) => {
                const field = fieldOf(item.field)
                const edit = editing && editing.field === item.field && editing.oldSource === item.source ? editing : null
                return <tr key={rowKey(item)}>
                  <td title={field ? undefined : 'Этого поля больше нет в списках сайта'}>{field?.title ?? item.field}</td>
                  <td>{edit
                    ? <form id="mkd-edit" onSubmit={(event) => void saveEdit(event)}>
                      <input className="sm" value={edit.source} onChange={(event) => setEditing({ ...edit, source: event.target.value })} required maxLength={500} autoFocus aria-label="Текст из файла" />
                    </form>
                    : item.source}</td>
                  <td>{edit
                    ? <select className="sm" value={edit.value} onChange={(event) => setEditing({ ...edit, value: event.target.value })} aria-label="Значение">
                      {optionsOf(item.field, edit.value).map((option) => <option key={option} value={option}>{option}</option>)}
                    </select>
                    : item.value}</td>
                  <td>{item.createdBy || <span className="dir-none">—</span>}</td>
                  <td><time dateTime={item.updatedAt}>{when(item.updatedAt)}</time></td>
                  <td>{edit
                    // Свой key у каждого набора кнопок: иначе React превратит нажатую «Изменить» в «Сохранить» (submit) во время клика.
                    ? <div className="mkd-actions" key="editing">
                      <Button type="submit" size="sm" className="with-icon" form="mkd-edit" icon={<SaveIcon size={14} />} loading={savingEdit} disabled={!edit.source.trim() || !edit.value}>Сохранить</Button>
                      <button type="button" className="secondary sm" onClick={() => setEditing(null)}>Отмена</button>
                    </div>
                    : <div className="mkd-actions" key="idle">
                      {field && <button type="button" className="secondary sm" onClick={() => setEditing({ field: item.field, oldSource: item.source, source: item.source, value: item.value })}>Изменить</button>}
                      <button type="button" className="danger sm" onClick={() => void remove(item)}>Удалить</button>
                    </div>}</td>
                </tr>
              })}
          </tbody>
        </table>
      </div>
    </section>
  </main>
}
