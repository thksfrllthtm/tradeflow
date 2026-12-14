// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { AppHeader } from './AppHeader'

// Курс НБРК в шапке не нужен — без сети.
vi.mock('@/shared/api/todayRates', () => ({ useTodayRates: () => null }))

const user = (role: User['role']): User => ({ id: 1, name: 'Тест', email: 'test@example.com', role })

afterEach(cleanup)

describe('AppHeader: администрирование', () => {
  it('«Решения маркировок» нет в «Администрировании» — вход кнопкой на странице «Маркировки»', () => {
    render(<AppHeader user={user('admin')} section="home" onLogout={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Администрирование/ }))

    expect(screen.queryByRole('menuitem', { name: 'Решения маркировок' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Обновление данных' })).toBeTruthy()
  })

  it.each(['invoicer', 'importer', 'moderator', 'translator', 'accountant', 'broker', 'client'] as const)('%s не видит админских разделов', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryByRole('button', { name: /Администрирование/ })).toBeNull()
    expect(screen.queryByText('Решения маркировок')).toBeNull()
  })
})

describe('AppHeader: клиент', () => {
  it('в шапке только «Маркировки» и профиль: без «Главной», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('client')} section="marking" onLogout={() => {}} />)

    expect(screen.getByRole('link', { name: 'Маркировки' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Главная' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
  })

  it('в разделах «Маркировки» и «Склад», «Передач» нет; открытый раздел отмечен', () => {
    render(<AppHeader user={user('client')} section="markingStock" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Маркировки', '/marking'], ['Склад', '/marking/stock']])
    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('link', { name: 'Передачи' })).toBeNull()
  })
})

describe('AppHeader: карго', () => {
  it('в шапке только «Передачи» и профиль: без «Главной», «Маркировок», «Склада», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('cargo')} section="markingShipments" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Передачи', '/marking/shipments']])
    expect(screen.getByRole('link', { name: 'Передачи' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('link', { name: 'Главная' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Маркировки' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Склад' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты|Администрирование/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
  })

  it.each(['admin', 'invoicer', 'importer', 'moderator'] as const)('%s не видит «Склад» и «Передачи»', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryByRole('link', { name: 'Склад' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Передачи' })).toBeNull()
  })
})
