import { useEffect, useState } from 'react'
import { AlertCircleIcon, EditIcon, PlusIcon, SaveIcon, TrashIcon } from '@/shared/components/icons'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Alert } from '@/shared/components/Alert/Alert'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuDate } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { listPath } from '@/features/marking/markingList'
import { BeforeNavigate, beforeNavigateEvent } from '@/shared/router/router'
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

const emptyProfile: RuleProfile = { document: { kind: '', number: '', from: '', to: '' }, producer: { name: '', address: '', taxId: '' } }

// У списков материалов и видов поле растёт по тексту (textarea), коды — в одну строку.
const columns: [keyof Row, string][] = [
  ['upper', 'Материал верха'], ['kinds', 'Вид обуви'], ['kpved', 'КП ВЭД'], ['gpc', 'GPC'],
  ['small', 'ТН ВЭД: 37 и ниже'], ['women', '38 и выше, женская'], ['men', '38 и выше, мужская'],
]

// Документ соответствия и его производитель.
function ProfileFields({ value, onChange }: { value: RuleProfile; onChange: (value: RuleProfile) => void }) {
  const document = (patch: Partial<RuleProfile['document']>) => onChange({ ...value, document: { ...value.document, ...patch } })
  const producer = (patch: Partial<RuleProfile['producer']>) => onChange({ ...value, producer: { ...value.producer, ...patch } })
  return <div className="mkr-fields">
    <div>
      <label className="drawer-field"><span>Документ</span>
        <select autoFocus value={value.document.kind} onChange={(event) => document({ kind: event.target.value })}>
          <option value="">—</option><option>Декларация</option><option>Сертификат</option>
        </select>
      </label>
      <label className="drawer-field"><span>Номер документа</span><input value={value.document.number} onChange={(event) => document({ number: event.target.value })} /></label>
      <label className="drawer-field"><span>Дата выдачи</span><input type="date" max="9999-12-31" value={value.document.from} onChange={(event) => document({ from: event.target.value })} /></label>
      <label className="drawer-field"><span>Дата окончания</span><input type="date" max="9999-12-31" value={value.document.to} onChange={(event) => document({ to: event.target.value })} /></label>
    </div>
    <div>
      <label className="drawer-field"><span>Производитель</span><input value={value.producer.name} onChange={(event) => producer({ name: event.target.value })} /></label>
      <label className="drawer-field"><span>Адрес производителя</span><input value={value.producer.address} onChange={(event) => producer({ address: event.target.value })} /></label>
      <label className="drawer-field"><span>Налоговый номер</span><input value={value.producer.taxId} onChange={(event) => producer({ taxId: event.target.value })} /></label>
    </div>
  </div>
}

const period = ({ from, to }: RuleProfile['document']) => from && to ? `${formatRuDate(from)} – ${formatRuDate(to)}` : from ? `с ${formatRuDate(from)}` : to ? `до ${formatRuDate(to)}` : '—'

const Missing = ({ children }: { children: string }) => <span className="mkr-missing"><AlertCircleIcon size={16} />{children}</span>

// Строка списка документов. Первый документ правило ставит в заказы само: чего в нём нет, то останется в заказе вопросом.
function DocumentCells({ value: { document, producer }, first }: { value: RuleProfile; first: boolean }) {
  // «Название по-китайски|латиницей»: главным — последнее.
  const names = producer.name.split('|')
  const name = names.pop()
  return <>
    <td>
      {document.number ? <><span className="mkr-kind"><b>{document.kind || 'Документ'}</b>{first && <span className="badge ok">Ставится сам</span>}</span><span className="mkr-line">{document.number}</span></>
        : <><Missing>Документ не указан</Missing>{first && <small>Программа оставит в заказе вопрос</small>}</>}
    </td>
    <td>{period(document)}</td>
    <td>
      {name || <Missing>Производитель не указан</Missing>}
      {names.length > 0 && <small>{names.join(' ')}</small>}
      {producer.address && <small>{producer.address}</small>}
    </td>
    <td className="mkr-code">{producer.taxId || '—'}</td>
  </>
}

// Документы взрослой или детской обуви списком; поля документа открываются на месте его строки. Единственный не удаляется.
function ProfileBlock({ title, values, onChange }: { title: string; values: RuleProfile[]; onChange: (values: RuleProfile[]) => void }) {
  const [open, setOpen] = useState<number | null>(null)
  const many = values.length > 1
  function remove(index: number) {
    onChange(values.filter((_, i) => i !== index))
    setOpen((now) => now === null || now === index ? null : now > index ? now - 1 : now)
  }
  return <section className="mkr-section" aria-label={title}>
    <div className="mkr-head">
      <h3>{title}</h3>
      <Button variant="secondary" className="with-icon" icon={<PlusIcon />} onClick={() => { onChange([...values, emptyProfile]); setOpen(values.length) }}>Добавить документ</Button>
    </div>
    <div className="dir-table-wrap">
      <table className="dir-table mkr-table mkr-documents">
        <thead><tr><th>Документ</th><th>Срок действия</th><th>Производитель</th><th>Налоговый номер</th><th><span className="sr-only">Действия</span></th></tr></thead>
        {/* Ключ — номер: поля управляемые, своего состояния у документа нет. */}
        <tbody>{values.map((value, index) => open === index
          ? <tr key={index}><td colSpan={5}><div className="mkr-edit" role="group" aria-label={`Документ ${index + 1}`}>
            <h4>Документ {index + 1}</h4>
            <ProfileFields value={value} onChange={(next) => onChange(values.map((old, i) => i === index ? next : old))} />
            <div className="mkr-edit-acts">
              <Button variant="secondary" onClick={() => setOpen(null)}>Готово</Button>
              {many && <Button variant="danger" onClick={() => remove(index)}>Удалить</Button>}
            </div>
          </div></td></tr>
          : <tr key={index}>
            <DocumentCells value={value} first={index === 0} />
            <td className="mkr-acts">
              <IconButton size="sm" tone="ghost" label={`Изменить документ ${index + 1}`} tooltip="Изменить" onClick={() => setOpen(index)}><EditIcon size={16} /></IconButton>
              {many && <IconButton size="sm" tone="ghost" label={`Удалить документ ${index + 1}`} tooltip="Удалить" onClick={() => remove(index)}><TrashIcon size={16} /></IconButton>}
            </td>
          </tr>)}
        </tbody>
      </table>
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
  // Сколько раз сохраняли: сервер отбрасывает пустые документы, номера сдвигаются — открытые поля закрываются.
  const [saves, setSaves] = useState(0)
  // Добавленная строка кодов — в ней сразу курсор.
  const [added, setAdded] = useState(-1)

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
      setDirty(false); setSaves((count) => count + 1)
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
      <PageHead title="Правила маркировок" back={<BackLink href={listPath()}>Маркировки</BackLink>}
        actions={<Button className="with-icon" icon={<SaveIcon />} onClick={() => void save()} loading={saving} loadingText="Сохраняем…" disabled={!dirty}>Сохранить</Button>} />
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
      {/* Во время сохранения форма недоступна: ответ сервера заменит её целиком и затёр бы введённое за это время. */}
      <fieldset className="mkr-form" disabled={saving}>
        {(loading || form) && <section className="mkr-section" aria-label="Коды по материалу и виду обуви">
          <div className="mkr-head">
            <div><h2>Коды по материалу и виду обуви</h2><p>Сочетания, которого нет в таблице, программа не угадывает: код вписывает человек. Материалы и виды — через «;»</p></div>
            {form && <Button variant="secondary" className="with-icon" icon={<PlusIcon />} onClick={() => { setAdded(form.groups.length); change({ ...form, groups: [...form.groups, emptyRow] }) }}>Добавить строку</Button>}
          </div>
          <div className="dir-table-wrap">
            <table className="dir-table mkr-table mkr-codes">
              <thead><tr>{columns.map(([key, title]) => <th key={key}>{title}</th>)}<th><span className="sr-only">Действия</span></th></tr></thead>
              <tbody>
                {!form || form.groups.length === 0 ? <EmptyRow colSpan={columns.length + 1}>{loading ? 'Загружаем…' : 'Строк пока нет'}</EmptyRow>
                  // Ключ — номер строки: поля управляемые, своего состояния у строки нет.
                  : form.groups.map((row, index) => <tr key={index}>
                    {columns.map(([key, title]) => <td key={key}>{key === 'upper' || key === 'kinds'
                      // Перенос строки — не часть списка: Enter не нужен, вставленный из Excel — пробел.
                      ? <textarea rows={2} autoFocus={index === added && key === 'upper'} value={row[key]} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }}
                        onChange={(event) => changeRow(index, { [key]: event.target.value.replace(/[\r\n]+/g, ' ') })} aria-label={`${title}, строка ${index + 1}`} />
                      : <input className="mkr-code" placeholder="—" value={row[key]} onChange={(event) => changeRow(index, { [key]: event.target.value })} aria-label={`${title}, строка ${index + 1}`} />}
                    </td>)}
                    <td className="mkr-acts"><IconButton size="sm" tone="ghost" label={`Удалить строку ${index + 1}`} tooltip="Удалить" onClick={() => change({ ...form, groups: form.groups.filter((_, i) => i !== index) })}><TrashIcon size={16} /></IconButton></td>
                  </tr>)}
              </tbody>
            </table>
          </div>
        </section>}
        {form && <section className="mkr-section" aria-label="Документы и производители">
          <div className="mkr-head"><div><h2>Документы и производители</h2><p>В заказ ставится первый документ, другой выбирают в ячейке. Производитель меняется вместе с документом</p></div></div>
          <ProfileBlock key={`adult-${saves}`} title="Взрослая обувь" values={[form.adult, ...form.adultMore]} onChange={([adult, ...adultMore]) => change({ ...form, adult, adultMore })} />
          <ProfileBlock key={`child-${saves}`} title="Детская обувь" values={[form.child, ...form.childMore]} onChange={([child, ...childMore]) => change({ ...form, child, childMore })} />
        </section>}
      </fieldset>
    </section>
  </main>
}
