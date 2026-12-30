// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '@/features/auth/authApi'
import { Role, User } from '@/shared/types/user'
import { BeforeNavigate, beforeNavigateEvent, navigate } from '@/shared/router/router'
import { App, internalPath } from './App'

const client: User = { id: 1, name: 'Тест', email: 'test@example.com', role: 'client' }

// Сеть подменена: сессия — из authApi.me; страницы, на которые попадаем, — заглушки (остальные не рисуются).
vi.mock('@/features/auth/authApi', () => ({ authApi: { me: vi.fn(), logout: vi.fn() } }))
vi.mock('@/features/auth/LoginPage', () => ({ LoginPage: ({ onLogin }: { onLogin: (user: User) => void }) => <button onClick={() => onLogin(client)}>Войти</button> }))
vi.mock('@/features/home/HomePage', () => ({ HomePage: () => <p>Главная</p> }))
vi.mock('@/features/marking/MarkingListPage', () => ({ MarkingListPage: ({ onLogout }: { onLogout: () => void }) => <><p>Список маркировок</p><button onClick={onLogout}>Выйти</button></> }))
// mounted — сколько раз страница заказа или «Приёмка» смонтирована: открытие заново (navigate с refresh) монтирует её с нуля.
const mounted = vi.hoisted(() => vi.fn())
vi.mock('@/features/marking/MarkingPage', async () => {
  const { useEffect } = await import('react')
  return { MarkingPage: ({ fileId }: { fileId: number }) => { useEffect(() => { mounted() }, []); return <p>Заказ {fileId}</p> } }
})
vi.mock('@/features/marking/AcceptancePage', async () => {
  const { useEffect } = await import('react')
  return { AcceptancePage: () => { useEffect(() => { mounted() }, []); return <p>Приёмка</p> } }
})

vi.mock('@/features/marking/warehouse/WarehousePage', () => ({ WarehousePage: () => <p>Склад</p> }))
vi.mock('@/features/marking/warehouse/DeletedOrderPage', () => ({ DeletedOrderPage: ({ deletedId }: { deletedId: number }) => <p>Удалённый заказ {deletedId}</p> }))
vi.mock('@/features/markingRules/MarkingRulesPage', () => ({ MarkingRulesPage: () => <p>Правила</p> }))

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

  // Склада и «Передач» у клиента нет (коды он отправляет со страницы заказа): старые адреса — в список, адрес заменяется.
  it.each(['/marking/stock', '/marking/stock/12', '/marking/stock/transfers', '/marking/stock/transfers?id=5&status=rejected'])('клиент на %s — в списке маркировок', async (path) => {
    await open(path, 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/marking'))
    expect(screen.queryByText(/Склад|Файл склада|Передачи/)).toBeNull()
  })

  it('без сессии на адресе со строкой запроса — вход, после входа — обратно на тот же адрес со строкой запроса', async () => {
    window.history.replaceState(null, '', '/marking?id=5&status=rejected')
    me.mockRejectedValue(Object.assign(new Error('Нужен вход'), { status: 401 }))
    render(<App />)
    const login = await screen.findByRole('button', { name: 'Войти' })
    expect(window.location.pathname).toBe('/login')

    login.click()

    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe('/marking?id=5&status=rejected')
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
    const origin = await loginFrom('/marking?next=https://evil.example')

    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.origin).toBe(origin)
    expect(window.location.pathname + window.location.search).toBe('/marking?next=https://evil.example')
  })

  it.each(['/нет-такой?next=/marking/stock', '/%2F%2Fevil.example'])('неизвестный адрес %s не запоминается — после входа стартовая страница', async (path) => {
    const origin = await loginFrom(path)

    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.origin).toBe(origin)
    expect(window.location.pathname + window.location.search).toBe('/marking')
  })

  it('клиент на /marking/shipments — в списке маркировок', async () => {
    await open('/marking/shipments', 'client')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })
})

describe('App: перенаправления карго', () => {
  // Старые страницы логиста («От клиентов», «Склад», «Импортёрам») убраны: их адреса тоже ведут в список маркировок.
  it.each(['/', '/marking/stock', '/marking/stock/12', '/marking/stock/transfers', '/marking/importer-shipments', '/estimates/goods', '/decisions', '/marking-rules', '/нет-такой',
    '/marking/shipments', '/marking/cargo-stock', '/marking/cargo-stock/12', '/marking/cargo-stock/transfers'])('карго на %s — в списке маркировок', async (path) => {
    await open(path, 'cargo')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })

  it('карго на /marking — остаётся', async () => {
    await open('/marking', 'cargo')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })

  it('карго на /marking/acceptance — остаётся', async () => {
    await open('/marking/acceptance?status=sent', 'cargo')
    expect(await screen.findByText('Приёмка')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe('/marking/acceptance?status=sent')
  })

  it('карго на /marking/12 — на странице заказа', async () => {
    await open('/marking/12', 'cargo')
    expect(await screen.findByText('Заказ 12')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/12')
  })
})

describe('App: приёмка импортёра — только импортёру, приёмка /marking/acceptance — логисту и клиенту', () => {
  it.each(['/marking/acceptance', '/marking/acceptance?id=5&status=sent'])('клиент на %s — остаётся', async (path) => {
    await open(path, 'client')
    expect(await screen.findByText('Приёмка')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })

  it.each(['/marking/importer-shipments', '/marking/importer-shipments?id=5&status=sent'])('импортер на %s — остаётся', async (path) => {
    await open(path, 'importer')
    expect(await screen.findByText('Приёмка')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })

  it.each([
    ['admin', '/marking/importer-shipments', '/'], ['invoicer', '/marking/importer-shipments', '/'], ['moderator', '/marking/importer-shipments', '/'], ['client', '/marking/importer-shipments', '/marking'],
    ['admin', '/marking/acceptance', '/'], ['importer', '/marking/acceptance', '/'],
    ['moderator', '/marking/acceptance', '/'], ['supplier', '/marking/acceptance', '/marking'], ['supplier', '/marking/importer-shipments', '/marking'],
  ] as [Role, string, string][])('%s на %s — на стартовой', async (role, path, start) => {
    await open(path, role)
    await waitFor(() => expect(window.location.pathname).toBe(start))
    expect(screen.queryByText('Приёмка')).toBeNull()
  })
})

// Администратор действует за отключённого импортёра: «Приёмка» от логистики открыта ему только с номером импортёра в адресе.
describe('App: «Приёмка» отключённого импортёра — администратору с ?importer=', () => {
  it.each(['/marking/importer-shipments?importer=5', '/marking/importer-shipments?importer=5&id=7&place=take'])('администратор на %s — остаётся', async (path) => {
    await open(path, 'admin')
    expect(await screen.findByText('Приёмка')).toBeTruthy()
    expect(window.location.pathname + window.location.search).toBe(path)
  })

  it.each([
    ['admin', '?importer=abc', '/'], ['admin', '?importer=', '/'], ['admin', '?importer=0', '/'], ['admin', '?importer=-5', '/'], ['admin', '?id=5', '/'],
    ['moderator', '?importer=5', '/'], ['invoicer', '?importer=5', '/'], ['client', '?importer=5', '/marking'], ['supplier', '?importer=5', '/marking'], ['cargo', '?importer=5', '/marking'],
  ] as [Role, string, string][])('%s на /marking/importer-shipments%s — на стартовой', async (role, search, start) => {
    await open(`/marking/importer-shipments${search}`, role)
    await waitFor(() => expect(window.location.pathname).toBe(start))
    expect(screen.queryByText('Приёмка')).toBeNull()
  })
})

describe('App: убранные страницы «Ввод в оборот» и «Передача клиенту»', () => {
  it.each([
    '/marking/importer-stock', '/marking/importer-stock/12', '/marking/importer-handover', '/marking/importer-handover/12',
  ])('импортёр на %s — в «Приёмке», адрес заменяется', async (path) => {
    await open(path, 'importer')
    expect(await screen.findByText('Приёмка')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/importer-shipments')
  })

  it.each([
    ['client', '/marking/importer-handover/12'], ['cargo', '/marking/importer-stock'], ['admin', '/marking/importer-stock'],
  ] as [Role, string][])('%s на %s — в списке заказов, адрес заменяется', async (role, path) => {
    await open(path, role)
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    await waitFor(() => expect(window.location.pathname).toBe('/marking'))
  })

  it('без «Маркировок» (инвойсер) — на главной', async () => {
    await open('/marking/importer-stock', 'invoicer')
    expect(await screen.findByText('Главная')).toBeTruthy()
    expect(window.location.pathname).toBe('/')
  })
})

describe('App: «Правила маркировок» — импортёру и администратору', () => {
  it.each(['importer', 'admin'] as Role[])('%s — открыты', async (role) => {
    await open('/marking-rules', role)
    expect(await screen.findByText('Правила')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking-rules')
  })
  it.each(['moderator', 'invoicer'] as Role[])('%s — на главной', async (role) => {
    await open('/marking-rules', role)
    expect(await screen.findByText('Главная')).toBeTruthy()
    expect(window.location.pathname).toBe('/')
  })
})

describe('App: «Склад маркировок» — только администратору', () => {
  it.each([['/marking/warehouse', 'Склад'], ['/marking/warehouse/deleted/3', 'Удалённый заказ 3']])('администратору %s — открыт', async (path, text) => {
    await open(path, 'admin')
    expect(await screen.findByText(text)).toBeTruthy()
    expect(window.location.pathname).toBe(path)
  })
  it.each([
    ['importer', '/marking/warehouse', '/'], ['importer', '/marking/warehouse/deleted/3', '/'], ['moderator', '/marking/warehouse', '/'],
    ['client', '/marking/warehouse', '/marking'], ['supplier', '/marking/warehouse/deleted/3', '/marking'], ['cargo', '/marking/warehouse', '/marking'],
  ] as [Role, string, string][])('%s на %s — уводит на %s', async (role, path, target) => {
    await open(path, role)
    await waitFor(() => expect(window.location.pathname).toBe(target))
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
  })
})

describe('App: выход спрашивает страницу', () => {
  it('страница отменила — сессия цела; proceed повторяет выход', async () => {
    await open('/marking', 'importer')
    await screen.findByText('Список маркировок')
    const before = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener(beforeNavigateEvent, before)
    try { screen.getByRole('button', { name: 'Выйти' }).click() } finally { window.removeEventListener(beforeNavigateEvent, before) }

    expect(before).toHaveBeenCalledTimes(1)
    const { logout, proceed } = (before.mock.calls[0][0] as BeforeNavigate).detail
    expect(logout).toBe(true)
    expect(authApi.logout).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('tradeflow.authenticated')).toBe('1')

    proceed()
    expect(await screen.findByRole('button', { name: 'Войти' })).toBeTruthy()
    expect(authApi.logout).toHaveBeenCalledTimes(1)
  })
})

describe('App: адрес возврата — только внутренний путь', () => {
  it.each(['/marking/acceptance', '/marking/importer-shipments?id=5&status=rejected', '/marking?next=https://evil.example'])('%s — как есть', (path) => {
    expect(internalPath(path)).toBe(path)
  })

  it.each(['//evil.example', '//evil.example/marking', '/\\evil.example', 'https://evil.example/marking', 'javascript:alert(1)', 'marking', ''])('%s — нет', (path) => {
    expect(internalPath(path)).toBeNull()
  })
})

describe('App: поставщик', () => {
  // Как клиент: старые адреса склада, файла склада и передач тоже ведут в список маркировок.
  it.each(['/', '/estimates/goods', '/decisions', '/marking/shipments', '/marking/stock', '/marking/stock/12', '/marking/stock/transfers', '/marking/cargo-stock', '/нет-такой'])('поставщик на %s — в списке маркировок', async (path) => {
    await open(path, 'supplier')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })

  it('поставщик на /marking — остаётся', async () => {
    await open('/marking', 'supplier')
    expect(await screen.findByText('Список маркировок')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking')
  })
})

// Уведомление из колокольчика ведёт туда, где человек уже стоит: без открытия заново он видел бы прежние данные.
describe('App: открыть страницу заново', () => {
  it('импортёр на заказе: navigate с refresh монтирует страницу заказа заново, без refresh — нет', async () => {
    await open('/marking/12', 'importer')
    expect(await screen.findByText('Заказ 12')).toBeTruthy()
    expect(mounted).toHaveBeenCalledTimes(1)

    act(() => navigate('/marking/12', { search: true }))
    expect(mounted).toHaveBeenCalledTimes(1)

    act(() => navigate('/marking/12', { search: true, refresh: true }))
    expect(mounted).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Заказ 12')).toBeTruthy()
    expect(window.location.pathname).toBe('/marking/12')
  })

  // «Приёмка» перечитывает накладные сама (useRefresh), не теряя идущее действие, — заново не монтируется.
  it('импортёр на «Приёмке»: navigate с refresh страницу не перемонтирует', async () => {
    await open('/marking/importer-shipments', 'importer')
    expect(await screen.findByText('Приёмка')).toBeTruthy()

    act(() => navigate('/marking/importer-shipments?id=5', { search: true, refresh: true }))
    expect(mounted).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('?id=5')
  })

  it('с «Приёмки» на заказ по уведомлению — страница заказа монтируется один раз', async () => {
    await open('/marking/importer-shipments', 'importer')
    expect(await screen.findByText('Приёмка')).toBeTruthy()

    act(() => navigate('/marking/12', { search: true, refresh: true }))
    expect(screen.getByText('Заказ 12')).toBeTruthy()
    expect(mounted).toHaveBeenCalledTimes(2)
  })
})
