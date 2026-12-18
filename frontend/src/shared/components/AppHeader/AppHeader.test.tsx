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

  it('в разделах только «Маркировки» — без «Склада» и «Передач» (коды отправляются со страницы заказа); раздел отмечен', () => {
    render(<AppHeader user={user('client')} section="marking" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Маркировки', '/marking']])
    expect(screen.getByRole('link', { name: 'Маркировки' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('link', { name: 'Склад' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Передачи' })).toBeNull()
  })
})

describe('AppHeader: поставщик', () => {
  it('в шапке только «Маркировки» и профиль: без «Склада», «Главной», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('supplier')} section="marking" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Маркировки', '/marking']])
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты|Администрирование/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
  })
})

describe('AppHeader: карго', () => {
  it('в шапке только «От клиентов», «Склад», «Импортёрам» и профиль: без «Главной», «Маркировок», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('cargo')} section="markingShipments" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['От клиентов', '/marking/shipments'], ['Склад', '/marking/cargo-stock'], ['Импортёрам', '/marking/cargo-stock/transfers'],
    ])
    expect(screen.getByRole('link', { name: 'От клиентов' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('aria-current')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Главная' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Маркировки' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'От логистики' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты|Администрирование/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
  })

  it('открыт склад карго — отмечен «Склад»', () => {
    render(<AppHeader user={user('cargo')} section="cargoStock" onLogout={() => {}} />)

    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('aria-current')).toBe('page')
  })

  it.each(['admin', 'invoicer', 'importer', 'moderator'] as const)('%s не видит «Склад» и «Передачи»', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryByRole('link', { name: 'Склад' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Передачи' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'От клиентов' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Импортёрам' })).toBeNull()
  })
})

describe('AppHeader: импортер', () => {
  it('рядом с «Маркировками» — «От логистики»', () => {
    render(<AppHeader user={user('importer')} section="importerShipments" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])
    const at = links.findIndex(([text]) => text === 'Маркировки')
    expect(links[at + 1]).toEqual(['От логистики', '/marking/importer-shipments'])
    expect(screen.getByRole('link', { name: 'От логистики' }).getAttribute('aria-current')).toBe('page')
  })

  it('после «От логистики» — «Ввод в оборот» и «Передача клиенту»; открытая отмечена', () => {
    render(<AppHeader user={user('importer')} section="importerHandover" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])
    const at = links.findIndex(([text]) => text === 'От логистики')
    expect(links.slice(at + 1, at + 3)).toEqual([['Ввод в оборот', '/marking/importer-stock'], ['Передача клиенту', '/marking/importer-handover']])
    expect(screen.getByRole('link', { name: 'Передача клиенту' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('link', { name: 'Ввод в оборот' }).getAttribute('aria-current')).toBeNull()
  })

  it.each(['admin', 'invoicer', 'moderator', 'client', 'cargo'] as const)('%s не видит «От логистики», «Ввод в оборот» и «Передача клиенту»', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryByRole('link', { name: 'От логистики' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Ввод в оборот' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Передача клиенту' })).toBeNull()
  })
})
