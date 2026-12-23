import { useEffect, useState } from 'react'
import { PlusIcon, SaveIcon } from '@/shared/components/icons'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Alert } from '@/shared/components/Alert/Alert'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { BeforeNavigate, beforeNavigateEvent, paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { RuleGroup, RuleProfile, Rules, markingRulesApi } from './markingRulesApi'
import '@/shared/styles/list-page.css'
import '@/shared/styles/drawer.css'
import './markingRules.css'

// Материалы и виды в поле — через «; », как в Excel пользователя.
type Row = Omit<RuleGroup, 'upper' | 'kinds'> & { upper: string; kinds: string }
type Form = Omit<Rules, 'groups'> & { groups: Row[] }

const split = (text: string) => text.split(';').map((part) => part.trim()).filter(Boolean)
const toForm = (rules: Rules): Form => ({ ...rules, groups: rules.groups.map((group) => ({ ...group, upper: group.upper.join('; '), kinds: group.kinds.join('; ') })) })
const toRules = (form: Form): Rules => ({ ...form, groups: form.groups.map((row) => ({ ...row, upper: split(row.upper), kinds: split(row.kinds) })) })
const emptyRow: Row = { upper: '', kinds: '', kpved: '', gpc: '', small: '', women: '', men: '' }

const columns: [keyof Row, string][] = [
  ['upper', 'Материал верха'], ['kinds', 'Вид обуви'], ['kpved', 'КП ВЭД'], ['gpc', 'GPC'],
  ['small', 'ТН ВЭД: 37 и ниже'], ['women', '38 и выше, женская'], ['men', '38 и выше, мужская'],
]

// Документ соответствия и производитель для взрослой или детской обуви.
function ProfileBlock({ title, value, onChange }: { title: string; value: RuleProfile; onChange: (value: RuleProfile) => void }) {
  const document = (patch: Partial<RuleProfile['document']>) => onChange({ ...value, document: { ...value.document, ...patch } })
  const producer = (patch: Partial<RuleProfile['producer']>) => onChange({ ...value, producer: { ...value.producer, ...patch } })
  return <section className="drawer-section mkr-profile" aria-label={title}>
    <h3>{title}</h3>
    <div className="mkr-fields">
      <label className="drawer-field"><span>Документ</span>
        <select value={value.document.kind} onChange={(event) => document({ kind: event.target.value })}>
          <option value="">—</option><option>Декларация</option><option>Сертификат</option>
        </select>
      </label>
      <label className="drawer-field"><span>Номер документа</span><input value={value.document.number} onChange={(event) => document({ number: event.target.value })} /></label>
      <label className="drawer-field"><span>Дата выдачи</span><input type="date" value={value.document.from} onChange={(event) => document({ from: event.target.value })} /></label>
      <label className="drawer-field"><span>Дата окончания</span><input type="date" value={value.document.to} onChange={(event) => document({ to: event.target.value })} /></label>
      <label className="drawer-field mkr-wide"><span>Производитель</span><input value={value.producer.name} onChange={(event) => producer({ name: event.target.value })} /></label>
      <label className="drawer-field mkr-wide"><span>Адрес производителя</span><input value={value.producer.address} onChange={(event) => producer({ address: event.target.value })} /></label>
      <label className="drawer-field"><span>Налоговый номер</span><input value={value.producer.taxId} onChange={(event) => producer({ taxId: event.target.value })} /></label>
    </div>
  </section>
}

// Правила маркировок: по ним сервер подставляет в файлы маркировок обуви коды, документ и производителя.
// Только импортёр и администратор (canMarkingRules): сервер проверяет права сам, а приложение не показывает страницу остальным.
export function MarkingRulesPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [form, setForm] = useState<Form | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    markingRulesApi.rules().then((rules) => setForm(toForm(rules))).catch((reason) => setError(errorMessage(reason))).finally(() => setLoading(false))
  }, [])

  // Уход с несохранёнными правками — вопрос, как на странице заказа (MarkingPage): закрытие вкладки спрашивает браузер,
  // переход, «Назад/Вперёд» и «Выйти» — мы; «Уйти» повторяет то же самое уже без слушателя.
  const confirm = useConfirm()
  useEffect(() => {
    if (!dirty) return
    let asked = false
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    const beforeNavigate = async (event: Event) => {
      event.preventDefault()
      // Окно уже открыто — второго не нужно.
      if (asked) return
      asked = true
      const leave = await confirm({ title: 'Уйти без сохранения?', text: 'Последние правки не сохранены и пропадут.', action: 'Уйти', danger: true })
      asked = false
      if (!leave) return
      window.removeEventListener(beforeNavigateEvent, beforeNavigate)
      ;(event as BeforeNavigate).detail.proceed()
    }
    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener(beforeNavigateEvent, beforeNavigate)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener(beforeNavigateEvent, beforeNavigate)
    }
  }, [dirty, confirm])

  const change = (next: Form) => { setForm(next); setDirty(true) }
  const changeRow = (index: number, patch: Partial<Row>) => form && change({ ...form, groups: form.groups.map((row, i) => i === index ? { ...row, ...patch } : row) })

  async function save() {
    if (!form) return
    setSaving(true); setError('')
    try {
      setForm(toForm(await markingRulesApi.save(toRules(form))))
      setDirty(false)
      setNotice('Правило сохранено')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page">
      <PageHead title="Правила маркировок" back={<BackLink href={paths.marking()}>Маркировки</BackLink>}
        subtitle="По этой таблице программа подставляет в файлы маркировок коды, документ и производителя; сочетания, которых нет в таблице, человек заполняет сам"
        actions={<Button className="with-icon" icon={<SaveIcon />} onClick={() => void save()} loading={saving} loadingText="Сохраняем…" disabled={!dirty}>Сохранить</Button>} />
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
      {/* Во время сохранения форма недоступна: ответ сервера заменит её целиком и затёр бы введённое за это время. */}
      <fieldset className="mkr-form" disabled={saving}>
        {(loading || form) && <div className="dir-table-wrap">
          <table className="sheet dir-table tall mkr-table">
            <thead><tr>{columns.map(([key, title]) => <th key={key}>{title}</th>)}<th>Действия</th></tr></thead>
            <tbody>
              {!form || form.groups.length === 0 ? <EmptyRow colSpan={columns.length + 1}>{loading ? 'Загружаем…' : 'Строк пока нет'}</EmptyRow>
                // Ключ — номер строки: поля управляемые, своего состояния у строки нет.
                : form.groups.map((row, index) => <tr key={index}>
                  {columns.map(([key, title]) => <td key={key}>
                    <input className="sm" value={row[key]} onChange={(event) => changeRow(index, { [key]: event.target.value })} aria-label={`${title}, строка ${index + 1}`} />
                  </td>)}
                  <td><button type="button" className="danger sm" onClick={() => change({ ...form, groups: form.groups.filter((_, i) => i !== index) })} aria-label={`Удалить строку ${index + 1}`}>Удалить</button></td>
                </tr>)}
            </tbody>
          </table>
        </div>}
        {form && <>
          <button type="button" className="secondary with-icon mkr-add" onClick={() => change({ ...form, groups: [...form.groups, emptyRow] })}><PlusIcon />Добавить строку</button>
          <div className="mkr-profiles">
            <ProfileBlock title="Взрослая обувь" value={form.adult} onChange={(adult) => change({ ...form, adult })} />
            <ProfileBlock title="Детская обувь" value={form.child} onChange={(child) => change({ ...form, child })} />
          </div>
        </>}
      </fieldset>
    </section>
  </main>
}
