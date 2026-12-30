import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'

// Настоящий clientShipmentsApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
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

const shipment: ClientShipment = { id: 4, status: 'sent', note: '', rejectedBySystem: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false,
  clientId: 5, clientName: 'ИП Сёмин', clientDeleted: false, codeCount: 300, createdAt: '2026-12-21T10:00:00Z', decidedAt: null,
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 300 }] }

describe('clientShipmentsApi', () => {
  it('shipments — GET из shipments; нет состава (null) и признаков — пустой состав и false; пустой ответ — пустой список', async () => {
    const { rejectedBySystem: _system, importerDeleted: _importer, clientDeleted: _client, ...bare } = shipment
    fetchMock.mockResolvedValue(json({ shipments: [shipment, { ...bare, id: 5, items: null }] }))
    expect(await clientShipmentsApi.shipments()).toEqual([shipment, { ...shipment, id: 5, items: [] }])
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await clientShipmentsApi.shipments()).toEqual([])
  })

  it('accept — count, при недостаче ещё missing и note; reject — причина и count', async () => {
    fetchMock.mockImplementation(async () => json({ ...shipment, status: 'accepted' }))
    expect((await clientShipmentsApi.accept(4, 300)).status).toBe('accepted')
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments/4/accept', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ count: 300 })

    const missing = [{ fileId: 1, sourceRow: 5, boxes: ['15271-010'] }]
    await clientShipmentsApi.accept(4, 300, missing, 'Не приехала')
    expect(JSON.parse(sent().body as string)).toEqual({ count: 300, missing, note: 'Не приехала' })

    await clientShipmentsApi.reject(4, 'Не тот товар', 300)
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments/4/reject', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ note: 'Не тот товар', count: 300 })
  })

  it('undo — POST без тела: накладная снова ждёт решения; нельзя — 409 с сообщением сервера; undoable из списка доходит до страницы', async () => {
    fetchMock.mockResolvedValue(json({ shipments: [{ ...shipment, status: 'accepted', undoable: true }] }))
    expect((await clientShipmentsApi.shipments())[0].undoable).toBe(true)

    fetchMock.mockResolvedValue(json({ ...shipment, items: null }))
    expect(await clientShipmentsApi.undo(4)).toEqual({ ...shipment, items: [] })
    expect(sent()).toEqual({ url: '/api/marking/client-shipments/4/undo', method: 'POST', body: undefined })

    fetchMock.mockResolvedValue(json({ error: { message: 'Приёмку уже не отменить' } }, 409))
    await expect(clientShipmentsApi.undo(4)).rejects.toMatchObject({ status: 409, message: 'Приёмку уже не отменить' })
  })

  it('boxes — GET коробок из rows; пустой ответ — пустой список', async () => {
    const rows = [{ fileId: 1, sourceRow: 5, boxes: [{ code: '15271-010', count: 12 }] }]
    fetchMock.mockResolvedValue(json({ rows }))
    expect(await clientShipmentsApi.boxes(4)).toEqual(rows)
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments/4/boxes', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await clientShipmentsApi.boxes(4)).toEqual([])
  })

  it('rows — GET полей и строк накладной; пустой ответ — пустые списки; photoUrl — адрес фото строки', async () => {
    const body = { fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 1, sourceRow: 5, cells: { brand: 'BONAVI' }, boxCode: '15274-001', photo: '' }] }
    fetchMock.mockResolvedValue(json(body))
    expect(await clientShipmentsApi.rows(4)).toEqual(body)
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments/4/rows', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await clientShipmentsApi.rows(4)).toEqual({ fields: [], rows: [] })
    expect(clientShipmentsApi.photoUrl(4, 1, 5)).toBe('/api/marking/client-shipments/4/photos/1/5')
  })

  it('recall — POST без тела, ответ 204; 409 — сообщение сервера', async () => {
    expect(await clientShipmentsApi.recall(4)).toBeUndefined()
    expect(sent()).toEqual({ url: '/api/marking/client-shipments/4/recall', method: 'POST', body: undefined })

    fetchMock.mockResolvedValue(json({ error: { message: 'Клиент уже принял накладную' } }, 409))
    await expect(clientShipmentsApi.recall(4)).rejects.toMatchObject({ status: 409, message: 'Клиент уже принял накладную' })
  })

  // Администратор действует за отключённого импортёра; без importer адреса прежние — их проверяют тесты выше.
  it('список и отзыв за импортёра importer — с ?importer=', async () => {
    fetchMock.mockResolvedValue(json({ shipments: [shipment] }))
    expect(await clientShipmentsApi.shipments(9)).toEqual([shipment])
    expect(sent()).toMatchObject({ url: '/api/marking/client-shipments?importer=9', method: 'GET' })

    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await clientShipmentsApi.recall(4, 9)).toBeUndefined()
    expect(sent()).toEqual({ url: '/api/marking/client-shipments/4/recall?importer=9', method: 'POST', body: undefined })
  })
})
