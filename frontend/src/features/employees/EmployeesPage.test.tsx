// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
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

    const row = await rowOf('user3@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(3, { name: 'Сотрудник 3', email: 'user3@example.com' }))
  })
})

describe('EmployeesPage, компания импортёра', () => {
  it('поле «Компания» в правке — у импортёра, у другой роли нет; правка уходит в PATCH', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ ...employee(2, 'importer'), company: 'Восток' }, employee(3, 'invoicer')])
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    const other = await rowOf('user3@example.com')
    fireEvent.click(within(other).getByRole('button', { name: 'Изменить' }))
    expect(within(other).getByLabelText('Имя')).toBeTruthy()
    expect(within(other).queryByLabelText('Компания')).toBeNull()

    const row = await rowOf('user2@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))
    const company = within(row).getByLabelText('Компания') as HTMLInputElement
    expect(company.value).toBe('Восток')
    fireEvent.change(company, { target: { value: ' Запад ' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(2, { name: 'Сотрудник 2', email: 'user2@example.com', company: 'Запад' }))
  })

  it('компания импортёру обязательна: в правке и в «Новом сотруднике» поле required', async () => {
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    const row = await rowOf('user2@example.com')
    fireEvent.click(within(row).getByRole('button', { name: 'Изменить' }))
    expect((within(row).getByLabelText('Компания') as HTMLInputElement).required).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Добавить сотрудника' }))
    const panel = within(screen.getByRole('dialog', { name: 'Новый сотрудник' }))
    fireEvent.change(panel.getByLabelText('Роль'), { target: { value: 'importer' } })
    expect((panel.getByLabelText('Компания') as HTMLInputElement).required).toBe(true)
  })

  it('роль «Импортёр» сохраняется вместе с компанией: после подтверждения строка открыта на правку; «Отмена» — прежняя роль, запроса нет', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([employee(3, 'invoicer')])
    vi.mocked(employeesApi.update).mockResolvedValue({ ...employee(3, 'importer'), company: 'Восток' })
    render(<ConfirmProvider><EmployeesPage user={admin} onLogout={() => {}} /></ConfirmProvider>)
    const role = async () => await screen.findByLabelText('Роль user3@example.com') as HTMLSelectElement
    const pick = async () => {
      fireEvent.change(await role(), { target: { value: 'importer' } })
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сменить роль' }))
      return await screen.findByLabelText('Компания') as HTMLInputElement
    }

    await pick()
    expect((await role()).value).toBe('importer')
    expect(employeesApi.update).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect((await role()).value).toBe('invoicer')
    expect(employeesApi.update).not.toHaveBeenCalled()

    fireEvent.change(await pick(), { target: { value: ' Восток ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(3, { name: 'Сотрудник 3', email: 'user3@example.com', company: 'Восток', role: 'importer' }))
    await waitFor(async () => expect((await role()).value).toBe('importer'))
    expect(screen.queryByLabelText('Компания')).toBeNull()
  })
})

describe('EmployeesPage, «Приёмка» отключённого импортёра', () => {
  const acceptance = async (id: number) => within(await rowOf(`user${id}@example.com`)).queryByRole('link', { name: 'Приёмка' })

  it('ссылка — только у заблокированного импортёра, ведёт в его «Приёмку»', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([
      employee(2, 'importer'), { ...employee(3, 'importer'), disabled: true }, { ...employee(4, 'cargo'), disabled: true }, { ...employee(5, 'client'), disabled: true }, employee(6, 'invoicer'),
    ])
    render(<EmployeesPage user={admin} onLogout={() => {}} />)
    expect((await acceptance(3))?.getAttribute('href')).toBe('/marking/importer-shipments?importer=3')
    for (const id of [2, 4, 5, 6]) expect(await acceptance(id)).toBeNull()
  })

  it('разблокировали — ссылки больше нет', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ ...employee(3, 'importer'), disabled: true }])
    vi.mocked(employeesApi.update).mockResolvedValue(employee(3, 'importer'))
    render(<ConfirmProvider><EmployeesPage user={admin} onLogout={() => {}} /></ConfirmProvider>)
    expect(await acceptance(3)).toBeTruthy()
    fireEvent.click(within(await rowOf('user3@example.com')).getByRole('button', { name: 'Разблокировать' }))
    await waitFor(async () => expect(await acceptance(3)).toBeNull())
    expect(employeesApi.update).toHaveBeenCalledWith(3, { disabled: false })
  })
})

describe('EmployeesPage, смена роли и блокировка', () => {
  const PENDING = 'Накладные, которые ждут приёмки этим сотрудником, отклонятся, а коды вернутся отправителю.'
  const roleOf = async (id: number) => await screen.findByLabelText(`Роль user${id}@example.com`) as HTMLSelectElement
  const open = () => render(<ConfirmProvider><EmployeesPage user={admin} onLogout={() => {}} /></ConfirmProvider>)
  beforeEach(() => { vi.mocked(employeesApi.list).mockResolvedValue([employee(2, 'importer'), employee(3, 'invoicer')]) })

  it('роль меняется после подтверждения (старая → новая, накладные); отказ — прежняя роль и запроса нет', async () => {
    vi.mocked(employeesApi.update).mockResolvedValue(employee(2, 'cargo'))
    open()
    fireEvent.change(await roleOf(2), { target: { value: 'cargo' } })
    let box = within(screen.getByRole('dialog', { name: 'Сменить роль Сотрудник 2: «Импортёр» → «Логистика»?' }))
    expect(box.getByText(PENDING)).toBeTruthy()
    fireEvent.click(box.getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await roleOf(2)).value).toBe('importer')
    expect(employeesApi.update).not.toHaveBeenCalled()

    fireEvent.change(await roleOf(2), { target: { value: 'cargo' } })
    box = within(screen.getByRole('dialog'))
    fireEvent.click(box.getByRole('button', { name: 'Сменить роль' }))
    await waitFor(() => expect(employeesApi.update).toHaveBeenCalledWith(2, { role: 'cargo' }))
    await waitFor(async () => expect((await roleOf(2)).value).toBe('cargo'))
  })

  it('сервер отказал (за сотрудником коды) — его сообщение, роль прежняя', async () => {
    vi.mocked(employeesApi.update).mockRejectedValue(Object.assign(new Error('За сотрудником числятся коды маркировки'), { status: 400 }))
    open()
    fireEvent.change(await roleOf(2), { target: { value: 'invoicer' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сменить роль' }))
    expect(await screen.findByText('За сотрудником числятся коды маркировки')).toBeTruthy()
    expect((await roleOf(2)).value).toBe('importer')
  })

  it('«Заблокировать» предупреждает о накладных только у тех, кто их принимает', async () => {
    open()
    for (const [id, warned] of [[2, true], [3, false]] as const) {
      fireEvent.click(within(await rowOf(`user${id}@example.com`)).getByRole('button', { name: 'Заблокировать' }))
      const box = within(screen.getByRole('dialog'))
      expect(box.queryByText(PENDING) !== null).toBe(warned)
      fireEvent.click(box.getByRole('button', { name: 'Отмена' }))
    }
  })
})
