// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppNotification } from '@/shared/api/notificationsApi'
import { NotificationsBell, noteTime } from './NotificationsBell'

type Page = { items: AppNotification[]; unread: number }
const { list, read } = vi.hoisted(() => ({
  list: vi.fn<(before?: number) => Promise<{ items: AppNotification[]; unread: number }>>(),
  read: vi.fn<(id?: number) => Promise<void>>(),
}))
vi.mock('@/shared/api/notificationsApi', () => ({ NOTIFICATIONS_PAGE: 30, notificationsApi: { list, read } }))

// Местное время: подписи не зависят от часового пояса компьютера.
const NOW = new Date(2026, 11, 28, 14, 0)
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()

const note = (over: Partial<AppNotification> = {}): AppNotification => ({ id: 1, kind: 'order_assigned', title: 'Новый заказ', detail: 'заказ.xlsx', fileId: 12, billId: null, createdAt: ago(5), readAt: null, ...over })
// count прочитанных уведомлений с id от from вниз: «Событие 100», «Событие 99»…
const notes = (from: number, count: number) => Array.from({ length: count }, (_, i) => note({ id: from - i, title: `Событие ${from - i}`, readAt: ago(1) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

// Список живёт на уровне модуля и переживает cleanup — у каждого теста свой пользователь.
let userId = 100

beforeEach(() => {
  userId += 10
  // setTimeout настоящий: на нём ждёт settle.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
  window.history.replaceState(null, '', '/')
  list.mockReset().mockResolvedValue({ items: [], unread: 0 })
  read.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(document, 'hidden')
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)) })
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const bell = () => screen.getByRole('button', { name: /^Уведомления/ })
const label = () => bell().getAttribute('aria-label')
const menu = () => screen.getByRole('menu', { name: 'Уведомления' })
const item = (name: string | RegExp) => within(menu()).getByRole('menuitem', { name })
const links = () => [...menu().querySelectorAll('a')]
const titles = () => links().map((link) => link.querySelector('.app-note-title')?.textContent)
const toggle = async () => { fireEvent.click(bell()); await settle() }

async function show(page?: Page) {
  if (page) list.mockResolvedValue(page)
  const view = render(<NotificationsBell userId={userId} />)
  await settle()
  return view
}
async function showOpen(page?: Page) {
  const view = await show(page)
  await toggle()
  return view
}

describe('noteTime', () => {
  it.each([
    ['сейчас', new Date(2026, 11, 28, 14, 0), 'только что'],
    ['59 секунд назад', new Date(2026, 11, 28, 13, 59, 1), 'только что'],
    ['часы сервера спешат', new Date(2026, 11, 28, 14, 3), 'только что'],
    ['минуту назад', new Date(2026, 11, 28, 13, 59), '1 мин назад'],
    ['5 минут назад', new Date(2026, 11, 28, 13, 55), '5 мин назад'],
    ['59 минут назад', new Date(2026, 11, 28, 13, 1), '59 мин назад'],
    ['ровно час назад', new Date(2026, 11, 28, 13, 0), '1 ч назад'],
    ['2 часа назад', new Date(2026, 11, 28, 11, 30), '2 ч назад'],
    ['сегодня в полночь', new Date(2026, 11, 28, 0, 0), '14 ч назад'],
    ['вчера', new Date(2026, 11, 27, 18, 20), 'вчера, 18:20'],
    ['вчера поздно', new Date(2026, 11, 27, 23, 59), 'вчера, 23:59'],
    ['позавчера', new Date(2026, 11, 26, 23, 59), '26.12'],
    ['в этом году', new Date(2026, 11, 20, 9, 0), '20.12'],
    ['в другом году', new Date(2025, 11, 20, 9, 0), '20.12.2025'],
  ])('%s', (_, date, text) => {
    expect(noteTime(date.toISOString(), NOW)).toBe(text)
  })

  it('после полуночи: 10 минут назад — минуты, 2 часа назад — уже «вчера»; 31 декабря 1 января — «вчера»', () => {
    expect(noteTime(new Date(2026, 11, 27, 23, 55).toISOString(), new Date(2026, 11, 28, 0, 5))).toBe('10 мин назад')
    expect(noteTime(new Date(2026, 11, 27, 23, 0).toISOString(), new Date(2026, 11, 28, 1, 0))).toBe('вчера, 23:00')
    expect(noteTime(new Date(2026, 11, 31, 18, 20).toISOString(), new Date(2027, 0, 1, 12, 0))).toBe('вчера, 18:20')
  })
})

describe('NotificationsBell: счётчик', () => {
  it.each([
    [0, 'Уведомления', undefined],
    [1, 'Уведомления: 1 непрочитанное', '1'],
    [3, 'Уведомления: 3 непрочитанных', '3'],
    [11, 'Уведомления: 11 непрочитанных', '11'],
    [21, 'Уведомления: 21 непрочитанное', '21'],
    [99, 'Уведомления: 99 непрочитанных', '99'],
    [120, 'Уведомления: 120 непрочитанных', '99+'],
  ])('%i непрочитанных — подпись «%s», на значке %s', async (unread, text, count) => {
    await show({ items: [note()], unread })
    expect(label()).toBe(text)
    expect(bell().querySelector('.app-header-bell-count')?.textContent).toBe(count)
  })
})

describe('NotificationsBell: окно', () => {
  it('до первого ответа — «Загружаем…», пришёл пустой список — «Уведомлений пока нет», без «Прочитать все»', async () => {
    const answer = deferred<Page>()
    list.mockReturnValue(answer.promise)
    await showOpen()
    expect(within(menu()).getByText('Уведомления')).toBeTruthy()
    expect(within(menu()).getByText('Загружаем…')).toBeTruthy()
    expect(bell().getAttribute('aria-expanded')).toBe('true')

    answer.resolve({ items: [], unread: 0 })
    await settle()
    expect(within(menu()).getByText('Уведомлений пока нет')).toBeTruthy()
    expect(within(menu()).queryByText('Загружаем…')).toBeNull()
    expect(within(menu()).queryByRole('menuitem')).toBeNull()
  })

  it('непрочитанное выделено и подписано «Не прочитано», прочитанное — нет; порядок — как пришли', async () => {
    await showOpen({ items: [note({ id: 2, title: 'Новое' }), note({ id: 1, title: 'Старое', readAt: ago(1) })], unread: 1 })
    expect(titles()).toEqual(['Не прочитано: Новое', 'Старое'])
    expect(links().map((link) => link.classList.contains('unread'))).toEqual([true, false])
  })

  it('вторая строка — «подробности · время», без подробностей — только время', async () => {
    await showOpen({ items: [note({ id: 2 }), note({ id: 1, detail: '', createdAt: ago(120) })], unread: 2 })
    expect(links().map((link) => link.querySelector('small')?.textContent)).toEqual(['заказ.xlsx · 5 мин назад', '2 ч назад'])
  })

  it('«Прочитать все» — только при непрочитанных', async () => {
    await showOpen({ items: [note({ readAt: ago(1) })], unread: 0 })
    expect(within(menu()).queryByRole('menuitem', { name: 'Прочитать все' })).toBeNull()
  })

  it('открытие перечитывает первую страницу, закрытие — нет; второй щелчок по колокольчику закрывает', async () => {
    await show()
    expect(list).toHaveBeenCalledTimes(1)
    list.mockResolvedValue({ items: [note({ title: 'Свежее' })], unread: 1 })
    await toggle()
    expect(list.mock.calls).toEqual([[undefined], [undefined]])
    expect(titles()).toEqual(['Не прочитано: Свежее'])

    await toggle()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('NotificationsBell: «Показать ещё»', () => {
  it('меньше 30 — кнопки нет', async () => {
    await showOpen({ items: notes(100, 29), unread: 0 })
    expect(links()).toHaveLength(29)
    expect(within(menu()).queryByRole('menuitem', { name: 'Показать ещё' })).toBeNull()
  })

  it('30 — догружает старые от последнего показанного, окно не закрывается; пришла неполная страница — кнопка пропадает', async () => {
    await showOpen({ items: notes(100, 30), unread: 0 })
    const older = deferred<Page>()
    list.mockReturnValue(older.promise)
    fireEvent.click(item('Показать ещё'))
    await settle()
    expect(list).toHaveBeenLastCalledWith(71)
    expect((item('Загружаем…') as HTMLButtonElement).disabled).toBe(true)

    older.resolve({ items: notes(70, 2), unread: 0 })
    await settle()
    expect(links()).toHaveLength(32)
    expect(titles().slice(-3)).toEqual(['Событие 71', 'Событие 70', 'Событие 69'])
    expect(within(menu()).queryByRole('menuitem', { name: /Показать ещё|Загружаем/ })).toBeNull()
  })

  it('догрузка не удалась — список прежний, кнопку можно нажать снова', async () => {
    await showOpen({ items: notes(100, 30), unread: 0 })
    list.mockRejectedValue(new Error('сеть недоступна'))
    fireEvent.click(item('Показать ещё'))
    await settle()
    expect(links()).toHaveLength(30)
    expect((item('Показать ещё') as HTMLButtonElement).disabled).toBe(false)
  })

  it('опрос не убирает догруженные: новое — сверху, без повторов; между страницами пропуск — остаётся свежая страница', async () => {
    await showOpen({ items: notes(100, 30), unread: 0 })
    list.mockResolvedValue({ items: notes(70, 2), unread: 0 })
    fireEvent.click(item('Показать ещё'))
    await settle()

    list.mockResolvedValue({ items: notes(101, 30), unread: 0 })
    await tick(30_000)
    expect(titles()).toEqual(notes(101, 33).map(({ title }) => title))
    expect(within(menu()).queryByRole('menuitem', { name: 'Показать ещё' })).toBeNull()

    list.mockResolvedValue({ items: notes(200, 30), unread: 0 })
    await tick(30_000)
    expect(titles()).toEqual(notes(200, 30).map(({ title }) => title))
    expect(item('Показать ещё')).toBeTruthy()
  })
})

describe('NotificationsBell: щелчок по уведомлению', () => {
  it.each([
    ['importer_bill', 12, 7, '/marking/importer-shipments?id=7'],
    ['importer_bill', 12, null, '/marking/importer-shipments'],
    ['importer_bill_recalled', null, 7, '/marking/importer-shipments?id=7'],
    ['importer_bill_recalled', null, null, '/marking/importer-shipments'],
    // Свою накладную клиенту импортёр видит на странице заказа, который создал сам (сервер называет заказ); в заказе
    // клиента её нет — в «Приёмку», к накладной от логистики.
    ['client_bill_accepted', 12, 7, '/marking/12'],
    ['client_bill_rejected', 12, 7, '/marking/12'],
    ['client_bill_accepted', null, 7, '/marking/importer-shipments'],
    ['client_bill_rejected', null, 7, '/marking/importer-shipments'],
    ['client_bill_undone', 12, 7, '/marking/12'],
    ['client_bill_undone', null, 7, '/marking/importer-shipments'],
    ['order_sent', 12, null, '/marking/12'],
    ['order_resent', 12, null, '/marking/12'],
    ['order_free', 12, null, '/marking/12'],
    ['order_unassigned', 12, null, '/marking/12'],
    ['order_assigned', 12, 7, '/marking/12'],
    // Клиенту — накладная от импортёра, логисту — от клиента: в «Приёмку» получателя; отозванной накладной уже нет — в список.
    ['client_bill_sent', null, 7, '/marking/acceptance?id=7'],
    ['client_bill_recalled', null, null, '/marking/acceptance'],
    ['cargo_bill_sent', null, 7, '/marking/acceptance?id=7'],
    ['cargo_bill_added', null, 7, '/marking/acceptance?id=7'],
    ['cargo_bill_recalled', null, 7, '/marking/acceptance?id=7'],
    ['cargo_bill_recalled', null, null, '/marking/acceptance'],
    // Решение по своей накладной отправитель и логист смотрят на странице заказа; заказа нет — в списке.
    ['cargo_bill_accepted', 12, 7, '/marking/12'],
    ['cargo_bill_rejected', 12, 7, '/marking/12'],
    ['cargo_bill_undone', 12, 7, '/marking/12'],
    ['importer_bill_accepted', 12, 7, '/marking/12'],
    ['importer_bill_rejected', 12, 7, '/marking/12'],
    ['importer_bill_undone', null, 7, '/marking'],
    ['order_taken', 12, null, '/marking/12'],
    ['order_returned', 12, null, '/marking/12'],
    ['rows_rejected', 12, null, '/marking/12'],
    ['marks_ready', 12, null, '/marking/12'],
    ['edit_decided', 12, null, '/marking/12'],
    ['importer_gone', null, null, '/marking'],
    // Коды отключённого импортёра — администратору; вместо накладной — номер импортёра.
    ['importer_stock', null, 9, '/marking/importer-shipments?importer=9'],
    ['importer_stock', null, null, '/marking'],
    ['order_assigned', null, null, '/marking'],
  ])('%s (заказ %s, накладная %s) ведёт на %s', async (kind, fileId, billId, url) => {
    await showOpen({ items: [note({ kind, fileId, billId })], unread: 1 })
    expect(links()[0].getAttribute('href')).toBe(url)
    fireEvent.click(item(/Новый заказ/))
    expect(window.location.pathname + window.location.search).toBe(url)
  })

  // importerBillId — накладная логистики, из которой импортёр передал коды; нужна только ответу клиента без заказа.
  it.each([
    ['client_bill_accepted', null, 7, 19420, '/marking/importer-shipments?id=19420'],
    ['client_bill_rejected', null, 7, 19420, '/marking/importer-shipments?id=19420'],
    ['client_bill_undone', null, 7, 19420, '/marking/importer-shipments?id=19420'],
    ['client_bill_accepted', null, 7, 0, '/marking/importer-shipments'],
    ['client_bill_rejected', null, 7, 0, '/marking/importer-shipments'],
    ['client_bill_accepted', 12, 7, 19420, '/marking/12'],
    ['client_bill_rejected', 12, 7, 19420, '/marking/12'],
    ['importer_stock', null, 9, 19420, '/marking/importer-shipments?importer=9'],
    ['importer_bill', null, 7, 19420, '/marking/importer-shipments?id=7'],
    ['cargo_bill_sent', null, 7, 19420, '/marking/acceptance?id=7'],
  ])('%s (заказ %s, накладная %s, накладная логистики %i) ведёт на %s', async (kind, fileId, billId, importerBillId, url) => {
    await showOpen({ items: [note({ kind, fileId, billId, importerBillId })], unread: 1 })
    expect(links()[0].getAttribute('href')).toBe(url)
    fireEvent.click(item(/Новый заказ/))
    expect(window.location.pathname + window.location.search).toBe(url)
  })

  it('уведомление ведёт на уже открытый адрес — страница всё равно открывается заново (данные на ней прежние)', async () => {
    window.history.replaceState(null, '', '/marking/12')
    await showOpen({ items: [note({ kind: 'edit_asked', fileId: 12 })], unread: 1 })
    const length = window.history.length
    const opened = vi.fn()
    window.addEventListener('tradeflow-navigate', opened)
    fireEvent.click(item(/Новый заказ/))
    window.removeEventListener('tradeflow-navigate', opened)

    expect(opened).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe('/marking/12')
    expect(window.history.length).toBe(length)
  })

  it('сразу прочитано, не дожидаясь сервера: отметка с id, счётчик меньше на одно, окно закрыто', async () => {
    await showOpen({ items: [note({ id: 9, title: 'Первое' }), note({ id: 8, title: 'Второе' })], unread: 5 })
    const saved = deferred<void>()
    read.mockReturnValue(saved.promise)
    fireEvent.click(item(/Первое/))

    expect(read.mock.calls).toEqual([[9]])
    expect(label()).toBe('Уведомления: 4 непрочитанных')
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(bell())
    expect(titles()).toEqual(['Первое', 'Не прочитано: Второе'])
    saved.resolve()
    await settle()
  })

  it('уже прочитанное — переход и закрытие, отметка не отправляется', async () => {
    await showOpen({ items: [note({ readAt: ago(1) })], unread: 2 })
    fireEvent.click(item(/Новый заказ/))
    expect(window.location.pathname).toBe('/marking/12')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect(label()).toBe('Уведомления: 2 непрочитанных')
  })
})

describe('NotificationsBell: отметка «прочитано» и опрос', () => {
  it('«Прочитать все» — запрос без id, все строки прочитаны, счётчика нет, окно открыто', async () => {
    await showOpen({ items: [note({ id: 9, title: 'Первое' }), note({ id: 8, title: 'Второе' })], unread: 40 })
    fireEvent.click(item('Прочитать все'))
    expect(read.mock.calls).toEqual([[undefined]])
    expect(titles()).toEqual(['Первое', 'Второе'])
    expect(menu().querySelector('.unread')).toBeNull()
    expect(label()).toBe('Уведомления')
    expect(within(menu()).queryByRole('menuitem', { name: 'Прочитать все' })).toBeNull()
    await settle()
  })

  it('список запрашивается только после завершения идущей отметки', async () => {
    await showOpen({ items: [note()], unread: 1 })
    const saved = deferred<void>()
    read.mockReturnValue(saved.promise)
    fireEvent.click(item('Прочитать все'))
    list.mockClear()
    await tick(30_000)
    expect(list).not.toHaveBeenCalled()

    saved.resolve()
    await settle()
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('ответ опроса, начатого до отметки, отбрасывается; следующий опрос идёт как обычно', async () => {
    await showOpen({ items: [note()], unread: 1 })
    const stale = deferred<Page>()
    list.mockReturnValue(stale.promise)
    await tick(30_000)
    fireEvent.click(item('Прочитать все'))
    stale.resolve({ items: [note()], unread: 1 })
    await settle()
    expect(label()).toBe('Уведомления')
    expect(titles()).toEqual(['Новый заказ'])

    list.mockResolvedValue({ items: [note({ id: 2, title: 'Новое' }), note({ readAt: ago(0) })], unread: 1 })
    await tick(30_000)
    expect(titles()).toEqual(['Не прочитано: Новое', 'Новый заказ'])
  })

  it('отметка не дошла — без сообщения об ошибке, следующий опрос возвращает непрочитанное', async () => {
    await showOpen({ items: [note()], unread: 1 })
    read.mockRejectedValue(new Error('сеть недоступна'))
    fireEvent.click(item('Прочитать все'))
    await settle()
    expect(label()).toBe('Уведомления')
    expect(screen.queryByText(/сеть недоступна/)).toBeNull()

    await tick(30_000)
    expect(label()).toBe('Уведомления: 1 непрочитанное')
  })
})

describe('NotificationsBell: опрос', () => {
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    fireEvent(document, new Event('visibilitychange'))
  }

  it('запрос при появлении и каждые 30 секунд; убран с экрана — запросов нет', async () => {
    const { unmount } = await show()
    expect(list).toHaveBeenCalledTimes(1)
    await tick(29_999)
    expect(list).toHaveBeenCalledTimes(1)

    list.mockResolvedValue({ items: [note()], unread: 1 })
    await tick(1)
    expect(list.mock.calls).toEqual([[undefined], [undefined]])
    expect(label()).toBe('Уведомления: 1 непрочитанное')
    await tick(30_000)
    expect(list).toHaveBeenCalledTimes(3)

    unmount()
    await tick(90_000)
    fireEvent(document, new Event('visibilitychange'))
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('вкладка скрыта — не запрашивает, вернулись на неё — сразу', async () => {
    await show()
    hide(true)
    await tick(90_000)
    expect(list).toHaveBeenCalledTimes(1)

    hide(false)
    expect(list).toHaveBeenCalledTimes(2)
    await settle()
  })

  it('открыта в скрытой вкладке — первый запрос только когда её показали', async () => {
    hide(true)
    await show()
    expect(list).not.toHaveBeenCalled()
    hide(false)
    expect(list).toHaveBeenCalledTimes(1)
    await settle()
  })

  it('пока запрос идёт, второй не начинается — ни по времени, ни при открытии окна', async () => {
    const slow = deferred<Page>()
    list.mockReturnValue(slow.promise)
    await show()
    await tick(60_000)
    await toggle()
    fireEvent(document, new Event('visibilitychange'))
    expect(list).toHaveBeenCalledTimes(1)

    slow.resolve({ items: [note()], unread: 1 })
    await settle()
    expect(label()).toBe('Уведомления: 1 непрочитанное')
    await tick(30_000)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('ошибка опроса не видна: список и счётчик прежние, следующий опрос обновляет', async () => {
    await showOpen({ items: [note()], unread: 1 })
    list.mockRejectedValue(new Error('сеть недоступна'))
    await tick(30_000)
    expect(label()).toBe('Уведомления: 1 непрочитанное')
    expect(titles()).toEqual(['Не прочитано: Новый заказ'])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/сеть недоступна/)).toBeNull()

    list.mockResolvedValue({ items: [note({ id: 2, title: 'Новое' })], unread: 3 })
    await tick(30_000)
    expect(label()).toBe('Уведомления: 3 непрочитанных')
    expect(titles()).toEqual(['Не прочитано: Новое'])
  })
})

describe('NotificationsBell: переход между страницами и смена пользователя', () => {
  it('шапка другой страницы сразу показывает прежний счётчик и список, не дожидаясь ответа', async () => {
    const { unmount } = await show({ items: [note()], unread: 3 })
    unmount()
    const next = deferred<Page>()
    list.mockReturnValue(next.promise)
    await showOpen()
    expect(label()).toBe('Уведомления: 3 непрочитанных')
    expect(titles()).toEqual(['Не прочитано: Новый заказ'])
    next.resolve({ items: [], unread: 0 })
    await settle()
  })

  it('вошёл другой — прежний список не виден; запоздавший ответ прежнему отбрасывается', async () => {
    const { rerender } = await showOpen({ items: [note()], unread: 3 })
    const late = deferred<Page>(), own = deferred<Page>()
    list.mockReturnValue(late.promise)
    await tick(30_000)
    list.mockReturnValue(own.promise)
    rerender(<NotificationsBell userId={userId + 1} />)
    expect(label()).toBe('Уведомления')
    expect(links()).toEqual([])
    expect(within(menu()).getByText('Загружаем…')).toBeTruthy()

    late.resolve({ items: [note({ title: 'Чужое' })], unread: 5 })
    await settle()
    expect(label()).toBe('Уведомления')
    expect(within(menu()).queryByText(/Чужое/)).toBeNull()

    own.resolve({ items: [note({ id: 50, title: 'Своё' })], unread: 1 })
    await settle()
    expect(label()).toBe('Уведомления: 1 непрочитанное')
    expect(titles()).toEqual(['Не прочитано: Своё'])
  })
})
