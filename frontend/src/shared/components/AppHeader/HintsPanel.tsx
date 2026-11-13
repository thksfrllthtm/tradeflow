import { useEffect, useState } from 'react'
import { request } from '@/shared/api/client'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { LinkText } from '@/shared/components/LinkText/LinkText'
import { errorMessage } from '@/shared/lib/errorMessage'
import { PlusIcon } from '../icons'

type Category = { title: string; text: string }
type Hints = { categories: Category[] }

// Шаблон для первого заполнения: администратор переименует, удалит лишнее и допишет своё.
const template: Category[] = ['Керамическая посуда', 'Цены', 'Коды ТН ВЭД', 'Документы для ввоза', 'Прочее'].map((title) => ({ title, text: '' }))

// «Справочник» из шапки: общие подсказки сотрудникам по категориям. Читают все, правит администратор
// (сервер закрывает сохранение requireAdmin; кнопка «Изменить» у остальных просто не показывается).
export function HintsPanel({ canEdit, onClose }: { canEdit: boolean; onClose: () => void }) {
  const [categories, setCategories] = useState<Category[] | null>(null)
  const [draft, setDraft] = useState<Category[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    request<Hints>('/api/hints').then((hints) => setCategories(hints.categories)).catch((reason) => setError(errorMessage(reason)))
  }, [])

  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(categories)
  function close() {
    if (dirty && !window.confirm('Закрыть без сохранения? Изменения пропадут.')) return
    onClose()
  }
  function cancel() {
    if (dirty && !window.confirm('Отменить изменения?')) return
    setDraft(null); setError('')
  }
  const edit = (index: number, change: Partial<Category>) => setDraft((current) => current && current.map((item, i) => i === index ? { ...item, ...change } : item))
  function remove(index: number) {
    const item = draft?.[index]
    if (item?.text.trim() && !window.confirm(`Удалить категорию «${item.title || 'без названия'}» вместе с текстом?`)) return
    setDraft((current) => current && current.filter((_, i) => i !== index))
  }
  async function save() {
    if (!draft) return
    if (draft.some((item) => !item.title.trim())) { setError('У каждой категории должно быть название.'); return }
    setBusy(true); setError('')
    try {
      const hints = await request<Hints>('/api/hints', { method: 'PUT', body: JSON.stringify({ categories: draft }) })
      setCategories(hints.categories); setDraft(null)
    } catch (reason) { setError(errorMessage(reason)) } finally { setBusy(false) }
  }

  const footer = draft !== null
    ? <><button type="button" className="secondary" onClick={cancel} disabled={busy}>Отмена</button><button type="button" onClick={() => void save()} disabled={busy || !dirty}>{busy ? 'Сохраняем…' : 'Сохранить'}</button></>
    : canEdit && categories !== null ? <button type="button" className="secondary" onClick={() => setDraft(categories.length > 0 ? categories : template)}>Изменить</button> : undefined

  // Читателю — только категории с текстом.
  const filled = categories?.filter((item) => item.text.trim()) ?? []
  return <Drawer className="hints-panel" title="Справочник" subtitle="Подсказки для сотрудников" onClose={close} footer={footer}>
    {error && <p className="banner error" role="alert">{error}</p>}
    {draft !== null ? <div className="hints-editor">
      {draft.map((item, index) => <section key={index} className="hints-edit-item">
        <div className="hints-edit-head">
          <input value={item.title} onChange={(event) => edit(index, { title: event.target.value })} placeholder="Название категории" aria-label={`Название категории ${index + 1}`} maxLength={100} />
          <button type="button" className="button-link hints-remove" onClick={() => remove(index)}>Удалить</button>
        </div>
        <textarea value={item.text} onChange={(event) => edit(index, { text: event.target.value })} placeholder="Подсказки этой категории. Переносы строк сохраняются, ссылки станут кликабельными." aria-label={`Текст категории ${item.title || index + 1}`} rows={5} />
      </section>)}
      <button type="button" className="secondary hints-add with-icon" onClick={() => setDraft((current) => [...(current ?? []), { title: '', text: '' }])}><PlusIcon />Добавить категорию</button>
    </div>
      : categories === null ? !error && <p className="hints-empty">Загрузка…</p>
      : filled.length > 0 ? <div className="hints-list">{filled.map((item, index) => <details key={`${index}-${item.title}`} className="hints-item" open={filled.length === 1}>
        <summary>{item.title}</summary>
        <div className="hints-text"><LinkText text={item.text} /></div>
      </details>)}</div>
      : <p className="hints-empty">{canEdit ? 'Подсказок пока нет. Нажмите «Изменить» — откроется шаблон с категориями.' : 'Подсказок пока нет.'}</p>}
  </Drawer>
}
