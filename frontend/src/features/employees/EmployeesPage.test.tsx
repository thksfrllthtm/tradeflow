// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { Employee, employeesApi } from './employeesApi'
import { EmployeesPage } from './EmployeesPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./employeesApi', () => ({ employeesApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 1, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const employee = (id: number, role: Employee['role'], access: Employee['access'] = {}): Employee =>
  ({ id, name: `Сотрудник ${id}`, email: `user${id}@example.com`, role, access, disabled: false, createdAt: '2026-12-01', estimateCount: 0 })

beforeEach(() => {
  vi.mocked(employeesApi.list).mockResolvedValue([employee(2, 'importer', { util_fee: true }), employee(3, 'client')])
  vi.mocked(employeesApi.update).mockImplementation(async (id, change) => employee(id, 'importer', change.access))
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const rowOf = async (email: string) => (await screen.findByText(email)).closest('tr') as HTMLElement

describe('EmployeesPage, доступ к разделам', () => {
  it('«Доступ» открывает панель: переключатель добавляет раздел поверх роли, совпадающая с ролью запись удаляется; access уходит в PATCH', async () => {
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    fireEvent.click(within(await rowOf('user2@example.com')).getByRole('button', { name: 'Доступ' }))

    const panel = within(screen.getByRole('dialog', { name: 'Доступ: Сотрудник 2' }))
    const toggle = (name: string) => panel.getByRole('switch', { name: new RegExp(name) }) as HTMLInputElement
    const save = panel.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement
    expect(toggle('Утильсбор').checked).toBe(true)
    expect(toggle('Сметы').checked).toBe(false)
    expect(panel.getAllByText('добавлено')).toHaveLength(1)
    expect(save.disabled).toBe(true)

    fireEvent.click(toggle('Сметы'))
    fireEvent.click(toggle('Утильсбор'))
    expect(toggle('Сметы').checked).toBe(true)
    expect(toggle('Утильсбор').checked).toBe(false)
    expect(within(toggle('Сметы').closest('label') as HTMLElement).getByText('добавлено')).toBeTruthy()
    fireEvent.click(save)

    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(2, { access: { estimates: true } }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Доступ сотрудника Сотрудник 2 к разделам сохранён.')).toBeTruthy()
  })

  it('ошибка сохранения показывается в панели, панель остаётся открытой', async () => {
    vi.mocked(employeesApi.update).mockRejectedValueOnce(new Error('Нет связи'))
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    fireEvent.click(within(await rowOf('user2@example.com')).getByRole('button', { name: 'Доступ' }))
    const panel = within(screen.getByRole('dialog'))
    fireEvent.click(panel.getByRole('switch', { name: /Сметы/ }))
    fireEvent.click(panel.getByRole('button', { name: 'Сохранить' }))

    expect((await panel.findByRole('alert')).textContent).toContain('Нет связи')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('у клиента кнопки «Доступ» нет; форма «Изменить» отправляет только имя и email', async () => {
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    expect(within(await rowOf('user3@example.com')).queryByRole('button', { name: 'Доступ' })).toBeNull()

    const row = await rowOf('user2@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(2, { name: 'Сотрудник 2', email: 'user2@example.com' }))
  })
})
