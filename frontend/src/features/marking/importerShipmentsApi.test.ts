import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'

// Настоящий importerShipmentsApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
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

const stockRow: CargoStockRow = { fileId: 1, fileName: 'заказ.xlsx', fileCreatedAt: '2026-12-10T08:00:00Z', clientName: 'ИП Сёмин', sourceRow: 5, name: 'Кроссовки', article: 'NB-574',
  sizes: '36-41', atCargo: 300, sent: 0, accepted: 0 }
const shipment: ImporterShipment = { id: 4, status: 'sent', note: '', rejectedBySystem: false, cargoId: 7, cargoName: 'Карго Алматы', cargoDeleted: false, importerId: 9,
  importerName: 'ТОО Импорт', importerDeleted: false, codeCount: 300, createdAt: '2026-12-14T10:00:00Z', decidedAt: null,
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 300 }] }

describe('importerShipmentsApi.stock и importers', () => {
  it('GET склада карго — строки из rows; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ rows: [stockRow] }))
    expect(await importerShipmentsApi.stock()).toEqual([stockRow])
    expect(sent()).toMatchObject({ url: '/api/marking/cargo-stock', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerShipmentsApi.stock()).toEqual([])
  })

  it('GET импортёров — из importers; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ importers: [{ id: 9, name: 'ТОО Импорт' }] }))
    expect(await importerShipmentsApi.importers()).toEqual([{ id: 9, name: 'ТОО Импорт' }])
    expect(sent()).toMatchObject({ url: '/api/marking/importers', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerShipmentsApi.importers()).toEqual([])
  })
})

describe('importerShipmentsApi.rows', () => {
  it('GET полей и строк передачи; пустой ответ — пустые списки; photoUrl — адрес фото строки', async () => {
    const body = { fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 1, sourceRow: 5, cells: { brand: 'BONAVI' }, boxCode: '15274-001', photo: '' }] }
    fetchMock.mockResolvedValue(json(body))
    expect(await importerShipmentsApi.rows(4)).toEqual(body)
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/rows', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerShipmentsApi.rows(4)).toEqual({ fields: [], rows: [] })
    expect(importerShipmentsApi.photoUrl(4, 1, 5)).toBe('/api/marking/importer-shipments/4/photos/1/5')
  })
})

describe('importerShipmentsApi.shipments', () => {
  it('GET передач — из shipments; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ shipments: [shipment] }))
    expect(await importerShipmentsApi.shipments()).toEqual([shipment])
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerShipmentsApi.shipments()).toEqual([])
  })

  it('нет состава (null) — пустой; признаки как пришли, нет полей — false', async () => {
    const bare: Partial<ImporterShipment> = { ...shipment }
    delete bare.rejectedBySystem
    delete bare.cargoDeleted
    delete bare.importerDeleted
    fetchMock.mockResolvedValue(json({ shipments: [{ ...shipment, status: 'rejected', rejectedBySystem: true, importerDeleted: true, cargoDeleted: true }, { ...bare, id: 5, items: null }] }))

    expect((await importerShipmentsApi.shipments()).map((item) => [item.id, item.rejectedBySystem, item.cargoDeleted, item.importerDeleted, item.items.length]))
      .toEqual([[4, true, true, true, 1], [5, false, false, false, 0]])
  })
})

// Администратор действует за отключённого импортёра; без него (сам импортёр) адреса прежние — их проверяют тесты выше.
describe('importerShipmentsApi: за импортёра importer', () => {
  it('список, строки и фото — с ?importer=', async () => {
    fetchMock.mockImplementation(async () => json({}))
    await importerShipmentsApi.shipments(9)
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments?importer=9', method: 'GET' })
    await importerShipmentsApi.rows(4, 9)
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/rows?importer=9', method: 'GET' })
    expect(importerShipmentsApi.photoUrl(4, 1, 5, 9)).toBe('/api/marking/importer-shipments/4/photos/1/5?importer=9')
  })
})

describe('importerShipmentsApi.send', () => {
  it('POST importerId, позиции и ключ; ответ — созданная передача', async () => {
    fetchMock.mockResolvedValue(json(shipment, 201))

    expect(await importerShipmentsApi.send(9, [{ fileId: 1, sourceRow: 5, count: 300 }], 'k1')).toEqual(shipment)
    const request = sent()
    expect(request.url).toBe('/api/marking/importer-shipments')
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body as string)).toEqual({ importerId: 9, items: [{ fileId: 1, sourceRow: 5, count: 300 }], requestKey: 'k1' })
  })

  it('409 — status и сообщение сервера; список нехватки из error.short тела — в short ошибки', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Кодов меньше, чем вы отправляете' } }, 409))
    const plain = await importerShipmentsApi.send(9, [{ fileId: 1, sourceRow: 5, count: 900 }]).catch((reason) => reason)
    expect(plain).toMatchObject({ status: 409, message: 'Кодов меньше, чем вы отправляете' })
    expect(plain.short).toBeUndefined()

    fetchMock.mockResolvedValue(json({ error: { message: 'Кодов меньше, чем вы отправляете', short: [{ fileId: 1, sourceRow: 5, stock: 12 }] } }, 409))
    await expect(importerShipmentsApi.send(9, [{ fileId: 1, sourceRow: 5, count: 900 }])).rejects.toMatchObject({ status: 409, short: [{ fileId: 1, sourceRow: 5, stock: 12 }] })
  })
})

describe('importerShipmentsApi.byKey', () => {
  it('200 — передача, 404 — null (с кодом not_found — бросает), прочие ошибки — бросает', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, items: null }))
    expect(await importerShipmentsApi.byKey('k 1')).toEqual({ ...shipment, items: [] })
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/by-key/k%201', method: 'GET' })

    fetchMock.mockResolvedValue(json({ error: { message: 'Передача не найдена' } }, 404))
    expect(await importerShipmentsApi.byKey('k1')).toBeNull()
    fetchMock.mockResolvedValue(json({ error: { code: 'not_found', message: 'Не найдено' } }, 404))
    await expect(importerShipmentsApi.byKey('k1')).rejects.toMatchObject({ status: 404 })
    fetchMock.mockResolvedValue(json({ error: { message: 'Ошибка сервера' } }, 502))
    await expect(importerShipmentsApi.byKey('k1')).rejects.toMatchObject({ status: 502 })
  })
})

describe('importerShipmentsApi.accept и reject', () => {
  it('accept — POST с количеством кодов; reject — с причиной и количеством; ответ — передача', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, status: 'accepted' }))
    expect((await importerShipmentsApi.accept(4, 300)).status).toBe('accepted')
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/accept', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ count: 300 })

    fetchMock.mockResolvedValue(json({ ...shipment, status: 'rejected', note: 'Не тот товар' }))
    expect(await importerShipmentsApi.reject(4, 'Не тот товар', 300)).toMatchObject({ status: 'rejected', note: 'Не тот товар' })
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/reject', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ note: 'Не тот товар', count: 300 })
  })

  it('undo — POST без тела, ответ — передача', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, items: null }))
    expect(await importerShipmentsApi.undo(4)).toEqual({ ...shipment, items: [] })
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/undo', method: 'POST', body: undefined })
  })

  it('409 у accept — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Передача уже решена' } }, 409))
    await expect(importerShipmentsApi.accept(4, 300)).rejects.toThrow('Передача уже решена')
  })

  it('accept с недостачей — count, missing и note в теле', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, status: 'accepted' }))
    const missing = [{ fileId: 1, sourceRow: 5, boxes: ['15271-010'] }, { fileId: 1, sourceRow: 6, boxes: [] }]

    await importerShipmentsApi.accept(4, 300, missing, 'Не приехала')
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/accept', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({
      count: 300, missing: [{ fileId: 1, sourceRow: 5, boxes: ['15271-010'] }, { fileId: 1, sourceRow: 6, boxes: [] }], note: 'Не приехала',
    })
  })
})

describe('importerShipmentsApi.recall и boxes', () => {
  it('recall — POST строк без номера передачи, ответ 204; 409 — сообщение сервера', async () => {
    expect(await importerShipmentsApi.recall([{ fileId: 1, sourceRow: 5 }])).toBeUndefined()
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/recall', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows: [{ fileId: 1, sourceRow: 5 }] })

    fetchMock.mockResolvedValue(json({ error: { message: 'Импортёр уже принял коды' } }, 409))
    await expect(importerShipmentsApi.recall([{ fileId: 1, sourceRow: 5 }])).rejects.toMatchObject({ status: 409, message: 'Импортёр уже принял коды' })
  })

  it('boxes — GET коробок из rows; пустой ответ — пустой список', async () => {
    const rows = [{ fileId: 1, sourceRow: 5, boxes: [{ code: '15271-010', count: 12 }] }]
    fetchMock.mockResolvedValue(json({ rows }))
    expect(await importerShipmentsApi.boxes(4)).toEqual(rows)
    expect(sent()).toMatchObject({ url: '/api/marking/importer-shipments/4/boxes', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerShipmentsApi.boxes(4)).toEqual([])
  })
})
