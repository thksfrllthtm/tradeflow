import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppNotification, notificationsApi } from './notificationsApi'

// Настоящий notificationsApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

// Адрес, метод и тело последнего запроса.
function sent() {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
  return { url, method: init.method ?? 'GET', body: init.body }
}

const note: AppNotification = { id: 15, kind: 'order_assigned', title: 'Новый заказ', detail: 'заказ.xlsx', fileId: 12, billId: null, createdAt: '2026-12-28T08:00:00Z', readAt: null }

describe('notificationsApi.list', () => {
  it('GET первой страницы — без before; ответ — уведомления и число непрочитанных', async () => {
    fetchMock.mockResolvedValue(json({ items: [note], unread: 4 }))
    expect(await notificationsApi.list()).toEqual({ items: [note], unread: 4 })
    expect(sent()).toMatchObject({ url: '/api/marking/notifications', method: 'GET', body: undefined })
  })

  it('более старые — ?before= с id последнего показанного', async () => {
    fetchMock.mockResolvedValue(json({ items: [], unread: 0 }))
    await notificationsApi.list(15)
    expect(sent()).toMatchObject({ url: '/api/marking/notifications?before=15', method: 'GET', body: undefined })
  })

  it('ошибка сервера — бросает со status и сообщением', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Ошибка сервера' } }, 502))
    await expect(notificationsApi.list()).rejects.toMatchObject({ status: 502 })
  })
})

describe('notificationsApi.read', () => {
  it('без id — POST с пустым объектом: прочитать все', async () => {
    expect(await notificationsApi.read()).toBeUndefined()
    expect(sent()).toEqual({ url: '/api/marking/notifications/read', method: 'POST', body: '{}' })
  })

  it('с id — POST со списком из одного id', async () => {
    expect(await notificationsApi.read(7)).toBeUndefined()
    expect(sent()).toEqual({ url: '/api/marking/notifications/read', method: 'POST', body: '{"ids":[7]}' })
  })
})
