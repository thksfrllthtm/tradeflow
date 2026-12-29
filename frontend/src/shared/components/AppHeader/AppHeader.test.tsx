// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { AppHeader } from './AppHeader'

// Курс НБРК в шапке не нужен — без сети.
vi.mock('@/shared/api/todayRates', () => ({ useTodayRates: () => null }))
// Уведомления — тоже без сети: пустой список.
const { list } = vi.hoisted(() => ({ list: vi.fn(async () => ({ items: [], unread: 0 })) }))
vi.mock('@/shared/api/notificationsApi', () => ({ NOTIFICATIONS_PAGE: 30, notificationsApi: { list, read: async () => undefined } }))

const user = (role: User['role']): User => ({ id: 1, name: 'Тест', email: 'test@example.com', role })

afterEach(() => { cleanup(); list.mockClear() })

describe('AppHeader: уведомления', () => {
  it.each(['admin', 'importer', 'moderator', 'client', 'supplier', 'cargo'] as const)('%s — участник «Маркировок»: колокольчик есть, список запрошен', async (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(await screen.findByRole('button', { name: 'Уведомления' })).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(1)
  })

  it.each(['invoicer', 'translator', 'broker', 'accountant'] as const)('%s — ни колокольчика, ни запросов', async (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(await screen.findByRole('button', { name: /Профиль/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Уведомления/ })).toBeNull()
    expect(list).not.toHaveBeenCalled()
  })
})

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
  it('в шапке только «Маркировки», «Приёмка» и профиль: без «Главной», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('client')} section="marking" onLogout={() => {}} />)

    expect(screen.getByRole('link', { name: 'Маркировки' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Главная' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
  })

  it('в разделах только «Маркировки» и «Приёмка» — без «Склада» и «Передач» (коды отправляются со страницы заказа); раздел отмечен', () => {
    render(<AppHeader user={user('client')} section="marking" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Маркировки', '/marking'], ['Приёмка', '/marking/acceptance']])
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
  it('в шапке только «Маркировки» (текущая) и профиль: без «Приёмки», «Главной», групп разделов и «Справочника»', () => {
    render(<AppHeader user={user('cargo')} section="marking" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Маркировки', '/marking']])
    expect(screen.getByRole('link', { name: 'Маркировки' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('link', { name: 'Главная' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Коды ТН ВЭД|Инструменты|Администрирование/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Справочник/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Профиль/ })).toBeTruthy()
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
  it('рядом с «Маркировками» — «Приёмка»', () => {
    render(<AppHeader user={user('importer')} section="importerShipments" onLogout={() => {}} />)

    const links = within(screen.getByRole('navigation', { name: 'Разделы' })).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])
    const at = links.findIndex(([text]) => text === 'Маркировки')
    expect(links[at + 1]).toEqual(['Приёмка', '/marking/importer-shipments'])
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('aria-current')).toBe('page')
  })

  it('пунктов «Ввод в оборот» и «Передача клиенту» нет — это на странице заказа', () => {
    render(<AppHeader user={user('importer')} section="marking" onLogout={() => {}} />)
    expect(screen.queryByRole('link', { name: 'Ввод в оборот' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Передача клиенту' })).toBeNull()
  })

  it.each(['admin', 'invoicer', 'moderator', 'client', 'cargo', 'supplier'] as const)('%s не видит приёмку импортёра', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    expect(screen.queryAllByRole('link', { name: 'Приёмка' }).map((link) => link.getAttribute('href'))).toEqual(role === 'client' ? ['/marking/acceptance'] : [])
  })
})

describe('AppHeader: перчатки', () => {
  it('«Перчатки» — пункт «Инструментов», а не ссылка в верхней строке', () => {
    render(<AppHeader user={user('invoicer')} section="gloves" onLogout={() => {}} />)

    expect(screen.queryByRole('link', { name: 'Перчатки' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Инструменты/ }))
    expect(screen.getByRole('menuitem', { name: 'Перчатки' }).getAttribute('href')).toBe('/gloves')
  })

  it.each(['translator', 'accountant'] as const)('%s без доступа к сметам «Перчатки» не видит', (role) => {
    render(<AppHeader user={user(role)} section="home" onLogout={() => {}} />)

    const tools = screen.queryByRole('button', { name: /Инструменты/ })
    if (tools) fireEvent.click(tools)
    expect(screen.queryByText('Перчатки')).toBeNull()
  })
})
