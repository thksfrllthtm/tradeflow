// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '@/features/auth/authApi'
import { Role, User } from '@/shared/types/user'
import { stockSelection } from '@/features/marking/stock/stockSelection'
import { navigate, paths } from '@/shared/router/router'
import { App, internalPath } from './App'

const client: User = { id: 1, name: 'Тест', email: 'test@example.com', role: 'client' }

// Сеть подменена: сессия — из authApi.me; страницы, на которые попадаем, — заглушки (остальные не рисуются).
vi.mock('@/features/auth/authApi', () => ({ authApi: { me: vi.fn(), logout: vi.fn() } }))
vi.mock('@/features/auth/LoginPage', () => ({ LoginPage: ({ onLogin }: { onLogin: (user: User) => void }) => <button onClick={() => onLogin(client)}>Войти</button> }))
vi.mock('@/features/home/HomePage', () => ({ HomePage: () => <p>Главная</p> }))
vi.mock('@/features/marking/MarkingListPage', () => ({ MarkingListPage: () => <p>Список маркировок</p> }))
vi.mock('@/features/marking/stock/TransfersPage', () => ({
  TransfersPage: () => <p>Передачи клиента</p>, CargoTransfersPage: () => <p>Передачи импортёрам</p>, ImporterShipmentsPage: () => <p>Передачи от карго</p>,
}))
// Заглушки «Склада» называют сторону: карго, импортёр (ввод в оборот, передача клиенту) или клиент.
const SIDES: Record<string, string> = { cargoStock: 'карго', importerStock: 'ввода в оборот', importerHandover: 'передачи клиенту' }
vi.mock('@/features/marking/stock/StockFilePage', () => ({ StockFilePage: ({ fileId, side }: { fileId: number; side?: { section: string } }) => <p>{side && SIDES[side.section] ? `Файл склада ${SIDES[side.section]}` : 'Файл склада'} {fileId}</p> }))
vi.mock('@/features/marking/stock/StockPage', () => ({ StockPage: ({ onLogout, side }: { onLogout: () => void; side?: { section: string } }) => <><p>{side && SIDES[side.section] ? `Склад ${SIDES[side.section]}` : 'Склад клиента'}</p><button onClick={onLogout}>Выйти</button></> }))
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
  it.each(['/', '/estimates/goods', '/decisions', '/marking-rules', '/marking/cargo-stock', '/marking/cargo-stock/transfers', '/нет-такой'])('клиент на %s — в списке маркировок', async (path) => {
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
    expect(await screen.findByText('Файл склада 12')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/stock/12')
  })

  it.each(['/marking/stock/transfers', '/marking/stock/transfers?id=5', '/marking/stock/transfers?status=rejected', '/marking/stock/transfers?id=5&status=accepted'])('клиент на %s — на новой странице «Передачи»', async (path) => {
    await open(path, 'client')
    expect(await screen.findByText('Передачи клиента')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })

  it('без сессии на «Передачах» с ?id= и ?status= — вход, после входа — обратно на тот же адрес со строкой запроса', async () => {
    window.history.replaceState(null, '', '/marking/stock/transfers?id=5&status=rejected')
    me.mockRejectedValue(Object.assign(new Error('Нужен вход'), { status: 401 }))
    render(<App />)
    const login = await screen.findByRole('button', { name: 'Войти' })
    expect(window.location.pathname).toBe('/login')

    login.click()

    expect(await screen.findByText('Передачи клиента')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe('/marking/stock/transfers?id=5&status=rejected')
  })

  // Вход без сессии и возврат: что запомнено — туда и ведёт navigate после входа.
  async function loginFrom(path: string) {
    window.history.replaceState(null, '', path)
    const origin = window.location.origin
    me.mockRejectedValue(Object.assign(new Error('Нужен вход'), { status: 401 }))
    render(<App />)
    const login = await screen.findByRole('button', { name: 'Войти' })
    expect(window.location.pathname).toBe('/login')
    login.click()
    return origin
  }

  it('?next=https://evil.example — просто строка запроса того же внутреннего пути, со страницы не уводит', async () => {
    const origin = await loginFrom('/marking/stock/transfers?next=https://evil.example')

    expect(await screen.findByText('Передачи клиента')).toBeTruthy()
    expect(window.location.origin).toBe(origin)
    expect(window.location.pathname + window.location.search).toBe('/marking/stock/transfers?next=https://evil.example')
  })

  it.each(['/нет-такой?next=/marking/stock', '/%2F%2Fevil.example'])('неизвестный адрес %s не запоминается — после входа стартовая страница', async (path) => {
    const origin = await loginFrom(path)

    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.origin).toBe(origin)
    expect(window.location.pathname + window.location.search).toBe('/marking')
  })

  it('переход «Склад» → «Передачи» → «Склад» не сбрасывает выбор кодов', async () => {
    await open('/marking/stock', 'client')
    await screen.findByText('Склад клиента')
    act(() => stockSelection.add([{ fileId: 1, sourceRow: 5, count: 10 }]))

    act(() => navigate(paths.markingStockTransfers({ id: 5 })))
    await screen.findByText('Передачи клиента')
    act(() => navigate(paths.markingStock))
    await screen.findByText('Склад клиента')

    expect(stockSelection.get()).toEqual({ '1:5': '10' })
    act(() => stockSelection.reset())
  })

  it('клиент на /marking/shipments — в списке маркировок', async () => {
    await open('/marking/shipments', 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })
})

describe('App: перенаправления карго', () => {
  it.each(['/', '/marking', '/marking/12', '/marking/stock', '/marking/stock/12', '/marking/stock/transfers', '/marking/importer-shipments', '/estimates/goods', '/decisions', '/marking-rules', '/нет-такой'])('карго на %s — в передачах', async (path) => {
    await open(path, 'cargo')
    expect(await screen.findByText('Передачи карго')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/shipments')
  })

  it('карго на /marking/shipments — остаётся', async () => {
    await open('/marking/shipments', 'cargo')
    expect(await screen.findByText('Передачи карго')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/shipments')
  })

  it('карго на /marking/cargo-stock — на своём складе', async () => {
    await open('/marking/cargo-stock', 'cargo')
    expect(await screen.findByText('Склад карго')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/cargo-stock')
  })

  it('карго на /marking/cargo-stock/12 — в файле своего склада', async () => {
    await open('/marking/cargo-stock/12', 'cargo')
    expect(await screen.findByText('Файл склада карго 12')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/cargo-stock/12')
  })

  it.each(['/marking/cargo-stock/transfers', '/marking/cargo-stock/transfers?id=5&status=rejected'])('карго на %s — в передачах импортёрам', async (path) => {
    await open(path, 'cargo')
    expect(await screen.findByText('Передачи импортёрам')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })
})

describe('App: передачи от карго — только импортеру', () => {
  it.each(['/marking/importer-shipments', '/marking/importer-shipments?id=5&status=sent'])('импортер на %s — остаётся', async (path) => {
    await open(path, 'importer')
    expect(await screen.findByText('Передачи от карго')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })

  it.each([['admin', '/'], ['invoicer', '/'], ['moderator', '/'], ['client', '/marking']] as [Role, string][])('%s на /marking/importer-shipments — на стартовой', async (role, start) => {
    await open('/marking/importer-shipments', role)
    await waitFor(() => expect(window.location.pathname).toBe(start))
    expect(screen.queryByText('Передачи от карго')).toBeNull()
  })
})

describe('App: ввод в оборот и передача клиенту — только импортеру', () => {
  it.each([
    ['/marking/importer-stock', 'Склад ввода в оборот'], ['/marking/importer-stock/12', 'Файл склада ввода в оборот 12'],
    ['/marking/importer-handover', 'Склад передачи клиенту'], ['/marking/importer-handover/12', 'Файл склада передачи клиенту 12'],
  ])('импортер на %s — остаётся', async (path, text) => {
    await open(path, 'importer')
    expect(await screen.findByText(text)).toBeTruthy()
    expect(window.location.pathname).toBe(path)
  })

  it.each([
    ['admin', '/marking/importer-stock', '/'], ['invoicer', '/marking/importer-handover', '/'], ['moderator', '/marking/importer-stock/12', '/'],
    ['client', '/marking/importer-handover/12', '/marking'], ['cargo', '/marking/importer-stock', '/marking/shipments'],
  ] as [Role, string, string][])('%s на %s — на стартовой', async (role, path, start) => {
    await open(path, role)
    await waitFor(() => expect(window.location.pathname).toBe(start))
    expect(screen.queryByText(/ввода в оборот|передачи клиенту/)).toBeNull()
  })
})

describe('App: склад и передачи — не для сотрудников', () => {
  it.each([
    ['invoicer', '/marking/stock'], ['invoicer', '/marking/stock/12'], ['invoicer', '/marking/stock/transfers'], ['invoicer', '/marking/shipments'],
    ['importer', '/marking/stock'], ['importer', '/marking/stock/12'], ['importer', '/marking/shipments'],
    ['admin', '/marking/stock'], ['admin', '/marking/stock/12'], ['admin', '/marking/stock/transfers'], ['admin', '/marking/shipments'],
    ['invoicer', '/marking/cargo-stock'], ['importer', '/marking/cargo-stock/12'], ['admin', '/marking/cargo-stock'], ['admin', '/marking/cargo-stock/transfers'],
  ] as [Role, string][])('%s на %s — на главной', async (role, path) => {
    await open(path, role)
    expect(await screen.findByText('Главная')).toBeTruthy()
    expect(window.location.pathname).toBe('/')
    expect(screen.queryByText('Склад клиента')).toBeNull()
    expect(screen.queryByText('Склад карго')).toBeNull()
    expect(screen.queryByText('Передачи импортёрам')).toBeNull()
    expect(screen.queryByText(/Файл склада/)).toBeNull()
    expect(screen.queryByText('Передачи карго')).toBeNull()
    expect(screen.queryByText('Передачи клиента')).toBeNull()
  })
})

describe('App: выход сбрасывает выбор кодов на складе', () => {
  it.each(['кнопка «Выйти»', 'сессия истекла'])('%s — выбор пуст', async (way) => {
    await open('/marking/stock', 'client')
    await screen.findByText('Склад клиента')
    stockSelection.add([{ fileId: 1, sourceRow: 5, count: 10 }])

    if (way === 'сессия истекла') window.dispatchEvent(new Event('tradeflow-session-expired'))
    else screen.getByRole('button', { name: 'Выйти' }).click()

    await waitFor(() => expect(screen.queryByText('Склад клиента')).toBeNull())
    expect(stockSelection.get()).toEqual({})
  })
})

describe('App: адрес возврата — только внутренний путь', () => {
  it.each(['/marking/stock', '/marking/stock/transfers?id=5&status=rejected', '/marking/stock/transfers?next=https://evil.example'])('%s — как есть', (path) => {
    expect(internalPath(path)).toBe(path)
  })

  it.each(['//evil.example', '//evil.example/marking', '/\\evil.example', 'https://evil.example/marking', 'javascript:alert(1)', 'marking', ''])('%s — нет', (path) => {
    expect(internalPath(path)).toBeNull()
  })
})

describe('App: поставщик', () => {
  // Как клиент, но без «Склада»: склад, файл склада и передачи тоже ведут в список маркировок.
  it.each(['/', '/estimates/goods', '/decisions', '/marking/shipments', '/marking/stock', '/marking/stock/12', '/marking/stock/transfers', '/marking/cargo-stock', '/нет-такой'])('поставщик на %s — в списке маркировок', async (path) => {
    await open(path, 'supplier')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
    expect(screen.queryByText('Склад клиента')).toBeNull()
    expect(screen.queryByText(/Файл склада/)).toBeNull()
    expect(screen.queryByText('Передачи клиента')).toBeNull()
  })

  it('поставщик на /marking — остаётся', async () => {
    await open('/marking', 'supplier')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })
})
