import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shipment, StockRow, shipmentsApi } from './shipmentsApi'

// Настоящий shipmentsApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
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

const stockRow: StockRow = { fileId: 1, fileName: 'заказ.xlsx', fileCreatedAt: '2026-12-10T08:00:00Z', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41',
  stock: 500, sent: 0, accepted: 0 }
const shipment: Shipment = { id: 4, status: 'sent', note: '', clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName: 'Карго Алматы', codeCount: 300,
  createdAt: '2026-12-14T10:00:00Z', decidedAt: null,
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 300, status: 'sent', note: '', decidedAt: null, bySystem: false }],
  rejectedBySystem: false, cargoDeleted: false }

describe('shipmentsApi.stock и cargos', () => {
  it('GET склада — строки из rows; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ rows: [stockRow] }))
    expect(await shipmentsApi.stock()).toEqual([stockRow])
    expect(sent()).toMatchObject({ url: '/api/marking/stock', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await shipmentsApi.stock()).toEqual([])
  })

  it('GET карго — из cargos; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ cargos: [{ id: 7, name: 'Карго Алматы' }] }))
    expect(await shipmentsApi.cargos()).toEqual([{ id: 7, name: 'Карго Алматы' }])
    expect(sent()).toMatchObject({ url: '/api/marking/cargos', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await shipmentsApi.cargos()).toEqual([])
  })
})

describe('shipmentsApi.shipments', () => {
  it('GET передач — из shipments; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ shipments: [shipment] }))
    expect(await shipmentsApi.shipments()).toEqual([shipment])
    expect(sent()).toMatchObject({ url: '/api/marking/shipments', method: 'GET' })

    fetchMock.mockResolvedValue(json({}))
    expect(await shipmentsApi.shipments()).toEqual([])
  })

  it('передача без items (null или нет поля) — пустой состав', async () => {
    const bare: Partial<Shipment> = { ...shipment }
    delete bare.items
    fetchMock.mockResolvedValue(json({ shipments: [{ ...bare, items: null }, { ...bare, id: 5 }] }))

    expect((await shipmentsApi.shipments()).map((item) => [item.id, item.items])).toEqual([[4, []], [5, []]])
  })

  it('решения строк — как пришли; нет полей (старый сервер) — статус, причина и время всей передачи', async () => {
    const old = { fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 300 }
    const rowed = { ...old, sourceRow: 6, status: 'rejected', note: 'Брак', decidedAt: '2026-12-15T08:00:00Z' }
    // Пустой статус (передачи импортёру) — тоже как у передачи, вместе с причиной и временем.
    const blank = { ...old, sourceRow: 8, status: '', note: '', decidedAt: null }
    fetchMock.mockResolvedValue(json({ shipments: [
      { ...shipment, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-16T09:00:00Z', rejectedBySystem: true, items: [old, blank] },
      { ...shipment, id: 5, items: [rowed, { ...old, sourceRow: 7, status: 'sent', note: '', decidedAt: null }] },
    ] }))

    expect((await shipmentsApi.shipments()).map((item) => item.items.map(({ status, note, decidedAt, bySystem }) => ({ status, note, decidedAt, bySystem })))).toEqual([
      [{ status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-16T09:00:00Z', bySystem: true }, { status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-16T09:00:00Z', bySystem: true }],
      [{ status: 'rejected', note: 'Брак', decidedAt: '2026-12-15T08:00:00Z', bySystem: false }, { status: 'sent', note: '', decidedAt: null, bySystem: false }],
    ])
  })

  it('признаки «отклонено системой» и «карго удалён» — как пришли; нет полей (старый сервер) — false', async () => {
    const bare: Partial<Shipment> = { ...shipment }
    delete bare.rejectedBySystem
    delete bare.cargoDeleted
    fetchMock.mockResolvedValue(json({ shipments: [{ ...shipment, status: 'rejected', rejectedBySystem: true, cargoDeleted: true, cargoId: 0 }, { ...bare, id: 5 }] }))

    expect((await shipmentsApi.shipments()).map((item) => [item.id, item.rejectedBySystem, item.cargoDeleted])).toEqual([[4, true, true], [5, false, false]])
  })
})

describe('shipmentsApi.fileShipments', () => {
  it('GET передач заказа — по номеру файла; строка без решения — статус передачи; пустой ответ — пустой список', async () => {
    const [{ status: _status, ...old }] = shipment.items
    fetchMock.mockResolvedValue(json({ shipments: [{ ...shipment, status: 'accepted', items: [old] }] }))
    expect((await shipmentsApi.fileShipments(12)).map((item) => [item.id, item.items.map((row) => row.status)])).toEqual([[4, ['accepted']]])
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/shipments', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await shipmentsApi.fileShipments(12)).toEqual([])
  })
})

describe('shipmentsApi.send', () => {
  it('POST cargoId и позиции; ответ — созданная передача', async () => {
    fetchMock.mockResolvedValue(json(shipment, 201))

    expect(await shipmentsApi.send(7, [{ fileId: 1, sourceRow: 5, count: 300 }, { fileId: 2, sourceRow: 3, count: 1 }])).toEqual(shipment)
    const request = sent()
    expect(request.url).toBe('/api/marking/shipments')
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body as string)).toEqual({ cargoId: 7, items: [{ fileId: 1, sourceRow: 5, count: 300 }, { fileId: 2, sourceRow: 3, count: 1 }] })
  })

  it('409 — ошибка со status 409 и сообщением сервера; список нехватки из error.short тела — в short ошибки', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'На складе меньше кодов, чем вы отправляете' } }, 409))
    const plain = await shipmentsApi.send(7, [{ fileId: 1, sourceRow: 5, count: 900 }]).catch((reason) => reason)
    expect(plain).toMatchObject({ status: 409, message: 'На складе меньше кодов, чем вы отправляете' })
    expect(plain.short).toBeUndefined()

    fetchMock.mockResolvedValue(json({ error: { message: 'На складе меньше кодов, чем вы отправляете', short: [{ fileId: 1, sourceRow: 5, stock: 12 }] } }, 409))
    await expect(shipmentsApi.send(7, [{ fileId: 1, sourceRow: 5, count: 900 }], 'k1')).rejects.toMatchObject({ status: 409, short: [{ fileId: 1, sourceRow: 5, stock: 12 }] })
    expect(JSON.parse(sent().body as string).requestKey).toBe('k1')
  })
})

describe('shipmentsApi.addItems и recall', () => {
  it('addItems — POST позиций в накладную; ответ — накладная; 409 — short из error.short тела', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, codeCount: 301, rejectedBySystem: undefined }))
    const items = [{ fileId: 1, sourceRow: 6, count: 1 }]

    expect(await shipmentsApi.addItems(4, items)).toEqual({ ...shipment, codeCount: 301 })
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/items', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ items })

    fetchMock.mockResolvedValue(json({ error: { message: 'Логист уже принял накладную', short: [{ fileId: 1, sourceRow: 6, stock: 0 }] } }, 409))
    await expect(shipmentsApi.addItems(4, items)).rejects.toMatchObject({ status: 409, message: 'Логист уже принял накладную', short: [{ fileId: 1, sourceRow: 6, stock: 0 }] })
  })

  it('recall — POST строк; 200 — накладная, 204 (убрана последняя строка) — null', async () => {
    const rows = [{ fileId: 1, sourceRow: 5 }]
    fetchMock.mockResolvedValue(json({ ...shipment, items: null }))

    expect(await shipmentsApi.recall(4, rows)).toEqual({ ...shipment, items: [] })
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/recall', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows })

    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await shipmentsApi.recall(4, rows)).toBeNull()

    fetchMock.mockResolvedValue(json({ error: { message: 'Логист уже принял или отклонил эту строку: обновите страницу' } }, 409))
    await expect(shipmentsApi.recall(4, rows)).rejects.toMatchObject({ status: 409, message: 'Логист уже принял или отклонил эту строку: обновите страницу' })
  })
})

describe('shipmentsApi.byKey', () => {
  it('GET по ключу: 200 — передача (без признаков — false, без состава — пустой), 404 — null (с кодом not_found — бросает), прочие ошибки — бросает', async () => {
    const bare: Partial<Shipment> = { ...shipment }
    delete bare.rejectedBySystem
    fetchMock.mockResolvedValue(json({ ...bare, items: null }))
    expect(await shipmentsApi.byKey('k-1')).toEqual({ ...shipment, items: [] })
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/by-key/k-1', method: 'GET' })

    fetchMock.mockResolvedValue(json({ error: { message: 'Передача не найдена' } }, 404))
    expect(await shipmentsApi.byKey('k-1')).toBeNull()
    // Старый сервер без этого адреса: 404 общего обработчика с кодом not_found — узнать не удалось.
    fetchMock.mockResolvedValue(json({ error: { code: 'not_found', message: 'Не найдено' } }, 404))
    await expect(shipmentsApi.byKey('k-1')).rejects.toMatchObject({ status: 404 })

    fetchMock.mockResolvedValue(json({ error: { message: 'Ошибка сервера' } }, 502))
    await expect(shipmentsApi.byKey('k-1')).rejects.toMatchObject({ status: 502 })
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(shipmentsApi.byKey('k-1')).rejects.toThrow('Failed to fetch')
  })
})

describe('shipmentsApi.accept и reject', () => {
  it('accept — POST без тела; reject — POST с причиной; ответ — передача', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, status: 'accepted' }))
    expect((await shipmentsApi.accept(4)).status).toBe('accepted')
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/accept', method: 'POST', body: undefined })

    fetchMock.mockResolvedValue(json({ ...shipment, status: 'rejected', note: 'Не тот товар' }))
    expect(await shipmentsApi.reject(4, 'Не тот товар')).toMatchObject({ status: 'rejected', note: 'Не тот товар' })
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/reject', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ note: 'Не тот товар' })
  })

  it('accept и reject со строками — rows в теле', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(shipment)))
    const rows = [{ fileId: 1, sourceRow: 5 }, { fileId: 2, sourceRow: 3 }]

    await shipmentsApi.accept(4, rows)
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/accept', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows })

    await shipmentsApi.reject(4, 'Брак', [rows[1]])
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/reject', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ note: 'Брак', rows: [{ fileId: 2, sourceRow: 3 }] })
  })

  it('409 у accept — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Передача уже решена' } }, 409))

    await expect(shipmentsApi.accept(4)).rejects.toThrow('Передача уже решена')
  })

  it('accept с недостачей — missingBoxes строки и причина note в теле', async () => {
    fetchMock.mockResolvedValue(json({ ...shipment, status: 'accepted', items: [{ ...shipment.items[0], status: 'accepted', missing: 12, missingBoxes: ['15271-010'], note: 'Не приехала' }] }))
    const rows = [{ fileId: 1, sourceRow: 5, count: 300, missingBoxes: ['15271-010'] }]

    expect((await shipmentsApi.accept(4, rows, 'Не приехала')).items[0]).toMatchObject({ status: 'accepted', missing: 12, missingBoxes: ['15271-010'], note: 'Не приехала' })
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/accept', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows: [{ fileId: 1, sourceRow: 5, count: 300, missingBoxes: ['15271-010'] }], note: 'Не приехала' })
  })
})

describe('shipmentsApi.undo и boxes', () => {
  it('undo — POST строк; ответ — передача; 409 — сообщение сервера', async () => {
    fetchMock.mockResolvedValue(json(shipment))
    expect(await shipmentsApi.undo(4, [{ fileId: 1, sourceRow: 5 }])).toEqual(shipment)
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/undo', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows: [{ fileId: 1, sourceRow: 5 }] })

    fetchMock.mockResolvedValue(json({ error: { message: 'Коды уже отправлены импортёру' } }, 409))
    await expect(shipmentsApi.undo(4, [{ fileId: 1, sourceRow: 5 }])).rejects.toMatchObject({ status: 409, message: 'Коды уже отправлены импортёру' })
  })

  it('boxes — GET коробок из rows; пустой ответ — пустой список', async () => {
    const rows = [{ fileId: 1, sourceRow: 5, boxes: [{ code: '15271-010', count: 12 }] }]
    fetchMock.mockResolvedValue(json({ rows }))
    expect(await shipmentsApi.boxes(4)).toEqual(rows)
    expect(sent()).toMatchObject({ url: '/api/marking/shipments/4/boxes', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await shipmentsApi.boxes(4)).toEqual([])
  })
})
