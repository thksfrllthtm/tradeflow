import { useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Role, roleLabels, roleOpens, Section, SectionAccess, sectionLabels, sectionOpen } from '@/shared/types/user'
import { Employee, employeesApi } from './employeesApi'

const sections = Object.keys(sectionLabels) as Section[]

// Запись нужна, только если раздел отличается от роли: совпадающая с ролью удаляется.
function withSection(access: SectionAccess, role: Role, section: Section, open: boolean): SectionAccess {
  const next = { ...access }
  if (open === roleOpens(role, section)) delete next[section]
  else next[section] = open
  return next
}

// Доступ сотрудника к разделам поверх роли (администратор): переключатели в двух группах —
// разделы, которые роль даёт, и которые не даёт. Отличия от роли помечены «закрыто» / «добавлено».
export function EmployeeAccessPanel({ employee, onClose, onSaved }: { employee: Employee; onClose: () => void; onSaved: (employee: Employee) => void }) {
  const [access, setAccess] = useState<SectionAccess>(employee.access ?? {})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { role } = employee
  const dirty = sections.some((section) => sectionOpen(role, access, section) !== sectionOpen(role, employee.access, section))

  async function save() {
    setSaving(true); setError('')
    try {
      onSaved(await employeesApi.update(employee.id, { access }))
    } catch (reason) {
      setError(errorMessage(reason))
      setSaving(false)
    }
  }

  const group = (title: string, byRole: boolean) => {
    const items = sections.filter((section) => roleOpens(role, section) === byRole)
    return items.length > 0 && <section className="emp-access-group">
      <h3>{title}</h3>
      {items.map((section) => {
        const open = sectionOpen(role, access, section)
        return <label key={section} className="emp-access-row">
          <span>{sectionLabels[section]}{open !== byRole && <small className={open ? 'added' : undefined}>{open ? 'добавлено' : 'закрыто'}</small>}</span>
          <input type="checkbox" role="switch" className="emp-switch" checked={open} onChange={(event) => setAccess(withSection(access, role, section, event.target.checked))} />
        </label>
      })}
    </section>
  }

  return <Drawer className="emp-access" title={`Доступ: ${employee.name || employee.email}`} subtitle={`Роль «${roleLabels[role]}»`} onClose={onClose} onSubmit={() => void save()}
    footer={<>
      {error && <p className="drawer-error" role="alert">{error}</p>}
      <button type="button" className="secondary" onClick={onClose}>Отмена</button>
      <Button type="submit" loading={saving} loadingText="Сохраняем…" disabled={!dirty}>Сохранить</Button>
    </>}>
    {group('Даёт роль', true)}
    {group('Не даёт роль', false)}
  </Drawer>
}
