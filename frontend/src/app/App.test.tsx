// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '@/features/auth/authApi'
import { Role } from '@/shared/types/user'
import { App } from './App'

// Сеть подменена: сессия — из authApi.me; страницы, на которые попадаем, — заглушки (остальные не рисуются).
vi.mock('@/features/auth/authApi', () => ({ authApi: { me: vi.fn(), logout: vi.fn() } }))
vi.mock('@/features/home/HomePage', () => ({ HomePage: () => <p>Главная</p> }))
vi.mock('@/features/marking/MarkingListPage', () => ({ MarkingListPage: () => <p>Список маркировок</p> }))

const me = vi.mocked(authApi.me)

beforeEach(() => { sessionStorage.clear() })
afterEach(() => { cleanup(); vi.resetAllMocks() })

async function open(path: string, role: Role) {
  window.history.replaceState(null, '', path)
  me.mockResolvedValue({ id: 1, name: 'Тест', email: 'test@example.com', role })
  render(<App />)
}

describe('App: перенаправления клиента', () => {
  it.each(['/', '/estimates/goods', '/decisions', '/marking-rules', '/нет-такой'])('клиент на %s — в списке маркировок', async (path) => {
    await open(path, 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })

  it('клиент на /marking — остаётся', async () => {
    await open('/marking', 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })

  it('не клиент на / — остаётся на главной', async () => {
    await open('/', 'importer')
    expect(await screen.findByText('Главная')).toBeTruthy()
    await waitFor(() => expect(window.location.pathname).toBe('/'))
  })
})
