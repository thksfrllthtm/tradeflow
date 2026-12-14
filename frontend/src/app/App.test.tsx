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
vi.mock('@/features/marking/MarkingStockPage', () => ({ MarkingStockPage: () => <p>Склад клиента</p>, MarkingStockFilePage: () => <p>Файл склада</p> }))
vi.mock('@/features/marking/MarkingShipmentsPage', () => ({ MarkingShipmentsPage: () => <p>Передачи карго</p> }))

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

  it('клиент на /marking/stock — остаётся на складе', async () => {
    await open('/marking/stock', 'client')
    expect(await screen.findByText('Склад клиента')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/stock')
  })

  it('клиент на /marking/stock/12 — остаётся в файле склада', async () => {
    await open('/marking/stock/12', 'client')
    expect(await screen.findByText('Файл склада')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/stock/12')
  })

  it('клиент на /marking/shipments — в списке маркировок', async () => {
    await open('/marking/shipments', 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })
})

describe('App: перенаправления карго', () => {
  it.each(['/', '/marking', '/marking/12', '/marking/stock', '/marking/stock/12', '/estimates/goods', '/decisions', '/marking-rules', '/нет-такой'])('карго на %s — в передачах', async (path) => {
    await open(path, 'cargo')
    expect(await screen.findByText('Передачи карго')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/shipments')
  })

  it('карго на /marking/shipments — остаётся', async () => {
    await open('/marking/shipments', 'cargo')
    expect(await screen.findByText('Передачи карго')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/shipments')
  })
})

describe('App: склад и передачи — не для сотрудников', () => {
  it.each([
    ['invoicer', '/marking/stock'], ['invoicer', '/marking/stock/12'], ['invoicer', '/marking/shipments'],
    ['importer', '/marking/stock'], ['importer', '/marking/stock/12'], ['importer', '/marking/shipments'],
    ['admin', '/marking/stock'], ['admin', '/marking/stock/12'], ['admin', '/marking/shipments'],
  ] as [Role, string][])('%s на %s — на главной', async (role, path) => {
    await open(path, role)
    expect(await screen.findByText('Главная')).toBeTruthy()
    expect(window.location.pathname).toBe('/')
    expect(screen.queryByText('Склад клиента')).toBeNull()
    expect(screen.queryByText('Файл склада')).toBeNull()
    expect(screen.queryByText('Передачи карго')).toBeNull()
  })
})
