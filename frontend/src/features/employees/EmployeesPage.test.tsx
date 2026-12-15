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
  vi.mocked(employeesApi.update).mockImplementation(async (id) => employee(id, 'importer'))
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const rowOf = async (email: string) => (await screen.findByText(email)).closest('tr') as HTMLElement

describe('EmployeesPage, доступ к разделам', () => {
  it('галочка добавляет раздел поверх роли, совпадающая с ролью запись удаляется; access уходит в PATCH', async () => {
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    const row = await rowOf('user2@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))

    const block = within(within(row).getByRole('group', { name: 'Доступ к разделам' }))
    const box = (name: string) => block.getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement
    expect(box('Утильсбор').checked).toBe(true)
    expect(box('Сметы').checked).toBe(false)
    expect(block.getByText('добавлено')).toBeTruthy()

    fireEvent.click(box('Сметы'))
    fireEvent.click(box('Утильсбор'))
    expect(box('Сметы').checked).toBe(true)
    expect(box('Утильсбор').checked).toBe(false)
    fireEvent.click(within(row).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(2, { name: 'Сотрудник 2', email: 'user2@example.com', access: { estimates: true } }))
  })

  it('клиенту блок не показывается и access не отправляется', async () => {
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    const row = await rowOf('user3@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))

    expect(within(row).queryByRole('group', { name: 'Доступ к разделам' })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(3, { name: 'Сотрудник 3', email: 'user3@example.com' }))
  })
})
