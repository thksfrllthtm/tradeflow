import { useEffect, useState } from 'react'
import { request } from '@/shared/api/client'
import { Alert } from '@/shared/components/Alert/Alert'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { LinkText } from '@/shared/components/LinkText/LinkText'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Toast } from '@/shared/components/Toast/Toast'
import { PlusIcon, SaveIcon } from '../icons'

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
  // Подсказки не загрузились — сообщение в панели; ошибка сохранения — тост.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const confirm = useConfirm()

  useEffect(() => {
    request<Hints>('/api/hints').then((hints) => setCategories(hints.categories)).catch((reason) => setLoadError(errorMessage(reason)))
  }, [])

  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(categories)
  async function close() {
    if (dirty && !(await confirm({ title: 'Закрыть без сохранения? Изменения пропадут.', action: 'Закрыть', danger: true }))) return
    onClose()
  }
  async function cancel() {
    if (dirty && !(await confirm({ title: 'Отменить изменения?', action: 'Сбросить изменения', cancel: 'Продолжить правку', danger: true }))) return
    setDraft(null); setError('')
  }
  const edit = (index: number, change: Partial<Category>) => setDraft((current) => current && current.map((item, i) => i === index ? { ...item, ...change } : item))
  async function remove(index: number) {
    const item = draft?.[index]
    if (item?.text.trim() && !(await confirm({ title: `Удалить категорию «${item.title || 'без названия'}» вместе с текстом?`, action: 'Удалить', danger: true }))) return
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
    ? <><button type="button" className="secondary" onClick={() => void cancel()} disabled={busy}>Отмена</button><button type="button" className="with-icon" onClick={() => void save()} disabled={busy || !dirty}>{busy ? 'Сохраняем…' : <><SaveIcon />Сохранить</>}</button></>
    : canEdit && categories !== null ? <button type="button" className="secondary" onClick={() => setDraft(categories.length > 0 ? categories : template)}>Изменить</button> : undefined

  // Читателю — только категории с текстом.
  const filled = categories?.filter((item) => item.text.trim()) ?? []
  return <Drawer className="hints-panel" title="Справочник" subtitle="Подсказки для сотрудников" onClose={() => void close()} footer={footer}>
    {loadError && <Alert>{loadError}</Alert>}
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    {draft !== null ? <div className="hints-editor">
      {draft.map((item, index) => <section key={index} className="hints-edit-item">
        <div className="hints-edit-head">
          <input value={item.title} onChange={(event) => edit(index, { title: event.target.value })} placeholder="Название категории" aria-label={`Название категории ${index + 1}`} maxLength={100} />
          <button type="button" className="button-link hints-remove" onClick={() => void remove(index)}>Удалить</button>
        </div>
        <textarea value={item.text} onChange={(event) => edit(index, { text: event.target.value })} placeholder="Подсказки этой категории. Переносы строк сохраняются, ссылки станут кликабельными." aria-label={`Текст категории ${item.title || index + 1}`} rows={5} />
      </section>)}
      <button type="button" className="secondary hints-add with-icon" onClick={() => setDraft((current) => [...(current ?? []), { title: '', text: '' }])}><PlusIcon />Добавить категорию</button>
    </div>
      : categories === null ? !loadError && <p className="hints-empty">Загрузка…</p>
      : filled.length > 0 ? <div className="hints-list">{filled.map((item, index) => <details key={`${index}-${item.title}`} className="hints-item" open={filled.length === 1}>
        <summary>{item.title}</summary>
        <div className="hints-text"><LinkText text={item.text} /></div>
      </details>)}</div>
      : <p className="hints-empty">{canEdit ? 'Подсказок пока нет. Нажмите «Изменить» — откроется шаблон с категориями.' : 'Подсказок пока нет.'}</p>}
  </Drawer>
}
