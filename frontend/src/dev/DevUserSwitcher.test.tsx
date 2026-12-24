// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '@/features/auth/authApi'
import { beforeNavigateEvent } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import DevUserSwitcher, { parseDevUsers } from './DevUserSwitcher'

vi.mock('@/features/auth/authApi', () => ({ authApi: { me: vi.fn(), login: vi.fn() } }))

const admin: User = { id: 1, name: 'Админ', email: 'admin@test.local', role: 'admin' }
const users = [{ name: 'Админ', email: 'Admin@test.local', password: 'a-pass' }, { name: 'Клиент', email: 'client@test.local', password: 'c-pass' }]

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubEnv('VITE_DEV_USERS', JSON.stringify(users))
  vi.mocked(authApi.me).mockResolvedValue(admin)
})
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.resetAllMocks() })

const openPanel = () => fireEvent.click(screen.getByRole('button', { name: /DEV/ }))

describe('parseDevUsers', () => {
  it('пусто — нет ни пользователей, ни ошибки', () => {
    for (const raw of [undefined, '', '  ', '[]']) expect(parseDevUsers(raw)).toEqual({ users: [], error: '' })
  })

  it.each(['{', '{}', 'null', '[null]', '[{"name":"А","email":"a@b.c"}]', '[{"name":"А","email":"a@b.c","password":1}]'])('неверное значение %s — ошибка без исключения', (raw) => {
    expect(parseDevUsers(raw)).toMatchObject({ users: [], error: expect.stringContaining('VITE_DEV_USERS') })
  })
})

describe('DevUserSwitcher', () => {
  it('без переменной панели нет, с неверным JSON — текст ошибки', () => {
    vi.stubEnv('VITE_DEV_USERS', '')
    const { container } = render(<DevUserSwitcher />)
    expect(container.innerHTML).toBe('')
    cleanup()

    vi.stubEnv('VITE_DEV_USERS', '[oops')
    render(<DevUserSwitcher />)
    openPanel()
    expect(screen.getByRole('alert').textContent).toContain('VITE_DEV_USERS')
  })

  it('подсвечивает текущего и помнит, что панель развёрнута', async () => {
    render(<DevUserSwitcher />)
    openPanel()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Админ' }).getAttribute('aria-current')).toBe('true'))
    expect(screen.getByRole('button', { name: 'Клиент' }).getAttribute('aria-current')).toBeNull()
    cleanup()

    render(<DevUserSwitcher />)
    expect(await screen.findByRole('button', { name: 'Клиент' })).toBeTruthy()
  })

  it('вход не удался — ошибка в панели, данные браузера на месте', async () => {
    vi.mocked(authApi.login).mockRejectedValue(Object.assign(new Error('Неверный email или пароль'), { status: 401 }))
    localStorage.setItem('utilFee.one', '{}')
    render(<DevUserSwitcher />)
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Клиент' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Клиент: Неверный email или пароль')
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem('utilFee.one')).toBe('{}')
  })

  it('вход удался — данные прошлого пользователя стёрты, пароль не сохранён, панель осталась развёрнутой', async () => {
    vi.mocked(authApi.login).mockResolvedValue({ ...admin, id: 2 })
    // jsdom не умеет переходить по адресу и пишет об этом в консоль.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const listen = vi.spyOn(window, 'addEventListener')
    localStorage.setItem('utilFee.one', '{}')
    sessionStorage.setItem('rc-open-question', '{}')
    render(<DevUserSwitcher />)
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Клиент' }))

    await waitFor(() => expect(listen.mock.calls.some(([type]) => type === 'pagehide')).toBe(true))
    expect(authApi.login).toHaveBeenCalledWith('client@test.local', 'c-pass')
    window.dispatchEvent(new Event('pagehide'))
    expect({ ...localStorage }).toEqual({ 'dev.userSwitcherOpen': '1' })
    expect(sessionStorage.length).toBe(0)
  })

  it('страница с несохранёнными правками не отпускает — входа нет', () => {
    window.addEventListener(beforeNavigateEvent, (event) => event.preventDefault(), { once: true })
    render(<DevUserSwitcher />)
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Клиент' }))
    expect(authApi.login).not.toHaveBeenCalled()
  })
})
