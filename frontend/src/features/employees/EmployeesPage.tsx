import { FormEvent, useEffect, useState } from 'react'
import { PlusIcon, SaveIcon } from '@/shared/components/icons'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { Alert } from '@/shared/components/Alert/Alert'
import { Toast } from '@/shared/components/Toast/Toast'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { canChangeAccess, Role, roleLabels, User } from '@/shared/types/user'
import { EmployeeAccessPanel } from './EmployeeAccessPanel'
import { EmployeeEstimatesPanel } from './EmployeeEstimatesPanel'
import { Employee, employeesApi, EmployeeUpdate } from './employeesApi'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import '@/shared/styles/list-page.css'
import './employees.css'

const roles = Object.keys(roleLabels) as Role[]
const emptyForm = { name: '', email: '', password: '', role: 'invoicer' as Role, company: '' }
// Накладные маркировок принимают логистика, импортёр и клиент: блокировка или другая роль отклоняет ждущие (на сервере).
const pendingText = (role: Role) => ['cargo', 'importer', 'client'].includes(role)
  ? 'Накладные, которые ждут приёмки этим сотрудником, отклонятся, а коды вернутся отправителю.' : undefined
const estimatesWord = (count: number) => plural(count, 'смета', 'сметы', 'смет')

// Сотрудники: роли, данные, пароль, блокировка, удаление и сметы каждого. Страница доступна
// только администратору: сервер проверяет права сам, а приложение не показывает её остальным.
export function EmployeesPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<Employee[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Ошибка загрузки списка — над таблицей; ошибки действий (error) и «готово» (notice) — тостом.
  const [listError, setListError] = useState('')
  const confirm = useConfirm()
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [saving, setSaving] = useState(false)
  const [passwordFor, setPasswordFor] = useState<number | null>(null)
  const [newPassword, setNewPassword] = useState('')
  // role — роль «Импортёр», выбранная в списке, но ещё не сохранённая: она уходит вместе с компанией (импортёру обязательна).
  const [editing, setEditing] = useState<{ id: number; name: string; email: string; company?: string; role?: Role } | null>(null)
  const [estimatesOf, setEstimatesOf] = useState<Employee | null>(null)
  const [accessOf, setAccessOf] = useState<Employee | null>(null)

  const load = () => employeesApi.list().then(setItems).catch((reason) => setListError(errorMessage(reason))).finally(() => setLoading(false))
  useEffect(() => { void load() }, [])

  // Ответ на изменение не считает сметы — число смет остаётся прежним.
  function replace(employee: Employee) {
    setItems((current) => current.map((item) => item.id === employee.id ? { ...employee, estimateCount: item.estimateCount } : item))
  }

  async function update(employee: Employee, change: EmployeeUpdate, done: string) {
    setError(''); setNotice('')
    try {
      replace(await employeesApi.update(employee.id, change))
      setNotice(done)
      return true
    } catch (reason) {
      setError(errorMessage(reason))
      return false
    }
  }

  async function create() {
    setSaving(true); setError(''); setNotice('')
    try {
      const employee = await employeesApi.create({ ...form, name: form.name.trim(), email: form.email.trim(), company: form.role === 'importer' ? form.company.trim() : undefined })
      setItems((current) => [...current, employee])
      setForm(emptyForm)
      setAdding(false)
      setNotice(`Сотрудник ${employee.name} добавлен. Передайте ему email и пароль для входа.`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  function cancelAdding() { setAdding(false); setForm(emptyForm) }

  async function savePassword(event: FormEvent, employee: Employee) {
    event.preventDefault()
    if (await update(employee, { password: newPassword }, `Пароль для ${employee.name || employee.email} изменён. Сотрудник войдёт заново с новым паролем.`)) {
      setPasswordFor(null)
      setNewPassword('')
    }
  }

  async function saveDetails(event: FormEvent, employee: Employee) {
    event.preventDefault()
    if (!editing) return
    const company = (editing.role ?? employee.role) === 'importer' ? editing.company?.trim() : undefined
    if (await update(employee, { name: editing.name.trim(), email: editing.email.trim(), company, role: editing.role }, `Данные сотрудника ${editing.name.trim() || editing.email.trim()} сохранены.`)) setEditing(null)
  }

  // Отказ или ошибка — в списке остаётся прежняя роль: его значение — роль из ответа сервера. Роль «Импортёр» сразу не
  // сохраняется: строка открывается на правку, роль уходит вместе с компанией («Отмена» — прежняя роль).
  async function changeRole(employee: Employee, role: Role) {
    if (editing?.role) setEditing(null)
    if (role === employee.role) return
    const who = employee.name || employee.email
    if (!(await confirm({ title: `Сменить роль ${who}: «${roleLabels[employee.role]}» → «${roleLabels[role]}»?`, text: pendingText(employee.role), action: 'Сменить роль' }))) return
    if (role === 'importer') {
      setEditing({ id: employee.id, name: employee.name, email: employee.email, company: '', role })
      setPasswordFor(null)
      return
    }
    void update(employee, { role }, `${who}: роль «${roleLabels[role]}».`)
  }

  async function toggleBlocked(employee: Employee) {
    const who = employee.name || employee.email
    if (!employee.disabled && !(await confirm({ title: `Заблокировать ${who}? Сотрудник сразу выйдет из системы и не сможет войти.`, text: pendingText(employee.role), action: 'Заблокировать' }))) return
    void update(employee, { disabled: !employee.disabled }, employee.disabled ? `${who} разблокирован.` : `${who} заблокирован.`)
  }

  async function remove(employee: Employee) {
    const who = employee.name || employee.email
    const estimates = employee.estimateCount > 0 ? ` Его ${employee.estimateCount} ${estimatesWord(employee.estimateCount)} перейдут к вам.` : ''
    if (!(await confirm({ title: `Удалить сотрудника ${who}? Он больше не сможет войти.${estimates} Добавленные им записи справочников останутся, автором станете вы. Отменить удаление нельзя.`, action: 'Удалить', danger: true }))) return
    setError(''); setNotice('')
    try {
      const moved = await employeesApi.remove(employee.id)
      setNotice(`${who} удалён.${moved > 0 ? ` ${moved} ${estimatesWord(moved)} теперь в ваших «Сметах».` : ''}`)
      await load()
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="employees" onLogout={onLogout} />
    <section className="directory-page">
      <PageHead title="Сотрудники" count={loading ? undefined : items.length}
        subtitle="Учётные записи сотрудников: роль, доступ (активен или заблокирован), пароль и их сметы."
        actions={<button type="button" className="dir-add with-icon" onClick={() => { setAdding(true); setNotice('') }}><PlusIcon />Добавить сотрудника</button>} />
      {error && <Toast onClose={() => setError('')}>{error}</Toast>}
      {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
      {adding && <Drawer title="Новый сотрудник" subtitle="Передайте сотруднику email и пароль для входа" className="emp-card" onClose={cancelAdding} onSubmit={() => void create()}
        footer={<>
          <button type="button" className="secondary" onClick={cancelAdding}>Отмена</button>
          <Button type="submit" loading={saving} loadingText="Сохраняем…">Добавить</Button>
        </>}>
        <div className="drawer-section">
          <label className="drawer-field"><span>Имя</span><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required maxLength={120} autoFocus /></label>
          <label className="drawer-field"><span>Email</span><input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required autoComplete="off" /></label>
          <label className="drawer-field"><span>Пароль</span><input value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required minLength={8} autoComplete="new-password" placeholder="не короче 8 символов" /></label>
          <label className="drawer-field"><span>Роль</span><select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as Role })}>{roles.map((role) => <option key={role} value={role}>{roleLabels[role]}</option>)}</select></label>
          {form.role === 'importer' && <label className="drawer-field"><span>Компания</span><input value={form.company} onChange={(event) => setForm({ ...form, company: event.target.value })} required maxLength={120} /></label>}
        </div>
      </Drawer>}
      {listError && <Alert onClose={() => setListError('')}>{listError}</Alert>}
      <div className={loading && items.length > 0 ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
        <table className="sheet sheet-rownum dir-table tall emp-table">
          <thead><tr><th>Сотрудник</th><th>Роль</th><th className="c-status">Статус</th><th className="emp-count-col">Сметы</th><th>Действия</th></tr></thead>
          <tbody>
            {items.length === 0 ? <tr><td colSpan={5} className="dir-empty">{loading ? 'Загружаем…' : 'Сотрудников пока нет.'}</td></tr>
              : items.map((employee) => {
                const self = employee.id === user.id
                const edit = editing?.id === employee.id ? editing : null
                return <tr key={employee.id} className={employee.disabled ? 'archived' : undefined}>
                  <td className="c-name">
                    {edit
                      ? <form id={`emp-edit-${employee.id}`} className="emp-edit" onSubmit={(event) => void saveDetails(event, employee)}>
                        <input className="sm" value={edit.name} onChange={(event) => setEditing({ ...edit, name: event.target.value })} required maxLength={120} autoFocus={!edit.role} placeholder="Имя" aria-label="Имя" />
                        <input className="sm" type="email" value={edit.email} onChange={(event) => setEditing({ ...edit, email: event.target.value })} required placeholder="Email" aria-label="Email" autoComplete="off" />
                        {(edit.role ?? employee.role) === 'importer' && <input className="sm" value={edit.company ?? ''} onChange={(event) => setEditing({ ...edit, company: event.target.value })} required maxLength={120} autoFocus={Boolean(edit.role)} placeholder="Компания" aria-label="Компания" />}
                      </form>
                      : <><strong>{employee.name || '—'}{employee.role === 'importer' && employee.company && <span className="emp-self"> · {employee.company}</span>}{self && <span className="emp-self"> (вы)</span>}</strong><small title={employee.email}>{employee.email}</small></>}
                  </td>
                  <td>
                    <select className="emp-role sm" value={edit?.role ?? employee.role} disabled={self} title={self ? 'Свою роль администратор изменить не может' : undefined} aria-label={`Роль ${employee.email}`}
                      onChange={(event) => void changeRole(employee, event.target.value as Role)}>
                      {roles.map((role) => <option key={role} value={role}>{roleLabels[role]}</option>)}
                    </select>
                  </td>
                  <td className="c-status"><span className={employee.disabled ? 'status-dot' : 'status-dot ok'}>{employee.disabled ? 'Заблокирован' : 'Активен'}</span></td>
                  <td className="emp-count-col">
                    <button type="button" className="chip-button emp-count" onClick={() => setEstimatesOf(employee)} disabled={employee.estimateCount === 0} title={employee.estimateCount ? 'Открыть сметы сотрудника' : 'Смет нет'}>{employee.estimateCount}</button>
                  </td>
                  <td>
                    {edit
                      // Свой key у каждого набора кнопок: иначе React превратит нажатую «Изменить» в
                      // «Сохранить» (type="submit") прямо во время клика, и браузер сразу отправит форму.
                      ? <div className="emp-actions" key="editing">
                        <button type="submit" className="sm with-icon" form={`emp-edit-${employee.id}`}><SaveIcon size={14} />Сохранить</button>
                        <button type="button" className="secondary sm" onClick={() => setEditing(null)}>Отмена</button>
                      </div>
                      : passwordFor === employee.id
                      ? <form className="emp-password" onSubmit={(event) => void savePassword(event, employee)}>
                        <input className="sm" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={8} required autoFocus autoComplete="new-password" placeholder="новый пароль" aria-label="Новый пароль" />
                        <button type="submit" className="sm with-icon"><SaveIcon size={14} />Сохранить</button>
                        <button type="button" className="secondary sm" onClick={() => { setPasswordFor(null); setNewPassword('') }}>Отмена</button>
                      </form>
                      : <div className="emp-actions" key="idle">
                        <button type="button" className="secondary sm" onClick={(event) => { event.preventDefault(); setEditing({ id: employee.id, name: employee.name, email: employee.email, company: employee.company }); setPasswordFor(null) }}>Изменить</button>
                        {canChangeAccess(employee.role) && <button type="button" className="secondary sm" onClick={() => setAccessOf(employee)}>Доступ</button>}
                        <button type="button" className="secondary sm" onClick={() => { setPasswordFor(employee.id); setNewPassword(''); setEditing(null) }}>Сменить пароль</button>
                        {!self && <button type="button" className="secondary sm" onClick={() => void toggleBlocked(employee)}>{employee.disabled ? 'Разблокировать' : 'Заблокировать'}</button>}
                        {employee.disabled && employee.role === 'importer' && <Link className="secondary sm" href={paths.importerShipments({ importer: employee.id })} title="Ввести коды в оборот и передать клиенту за отключённого импортёра">Приёмка</Link>}
                        {!self && <button type="button" className="danger sm" onClick={() => void remove(employee)}>Удалить</button>}
                      </div>}
                  </td>
                </tr>
              })}
          </tbody>
        </table>
      </div>
      <p className="dir-foot">Сотрудники входят по email и паролю, которые вы им задали. Смена пароля, блокировка и удаление сразу завершают их сеансы; сметы удалённого сотрудника переходят к вам.</p>
    </section>
    {estimatesOf && <EmployeeEstimatesPanel employee={estimatesOf} onClose={() => setEstimatesOf(null)} />}
    {accessOf && <EmployeeAccessPanel employee={accessOf} onClose={() => setAccessOf(null)}
      onSaved={(saved) => { replace(saved); setAccessOf(null); setError(''); setNotice(`Доступ сотрудника ${saved.name || saved.email} к разделам сохранён.`) }} />}
  </main>
}
