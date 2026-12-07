// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

  it.each(['invoicer', 'marker', 'moderator', 'translator', 'accountant', 'broker'] as const)('%s не видит админских разделов', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryByRole('button', { name: /Администрирование/ })).toBeNull()
    expect(screen.queryByText('Решения маркировок')).toBeNull()
  })
})
