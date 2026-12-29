import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CirculationDetails, HandoverDetails, ImporterOperation, ImporterStockRow, importerStockApi } from './importerStockApi'

// Настоящий importerStockApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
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

const stockRow: ImporterStockRow = { fileId: 1, fileName: 'заказ.xlsx', fileCreatedAt: '2026-12-10T08:00:00Z', clientName: 'ИП Сёмин', sourceRow: 5, name: 'Кроссовки', article: 'NB-574',
  sizes: '36-41', accepted: 200, circulated: 60, handed: 40 }
const operation: ImporterOperation = { id: 3, kind: 'circulate', codeCount: 60, createdAt: '2026-12-15T10:00:00Z',
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 60 }] }

describe('importerStockApi.stock', () => {
  it('GET склада импортёра — строки из rows; пустой ответ — пустой список', async () => {
    fetchMock.mockResolvedValue(json({ rows: [stockRow] }))
    expect(await importerStockApi.stock()).toEqual([stockRow])
    expect(sent()).toMatchObject({ url: '/api/marking/importer-stock', method: 'GET', body: undefined })

    fetchMock.mockResolvedValue(json({}))
    expect(await importerStockApi.stock()).toEqual([])
  })

  it('администратор за отключённого импортёра — ?importer=', async () => {
    fetchMock.mockResolvedValue(json({ rows: [stockRow] }))
    expect(await importerStockApi.stock(9)).toEqual([stockRow])
    expect(sent()).toMatchObject({ url: '/api/marking/importer-stock?importer=9', method: 'GET' })
  })
})

it('ввод в оборот и передача клиенту: данные окна — в теле запроса полем details', async () => {
  const details: CirculationDetails = {
    declaration: { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' },
    document: { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345', issuedAt: '2025-07-10' },
    goods: [{ fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' }],
  }
  const items = [{ fileId: 1, sourceRow: 5, count: 60 }]
  fetchMock.mockImplementation(async () => json(operation, 201))
  await importerStockApi.circulate(7, items, 'k1', details)
  expect(JSON.parse(sent().body as string)).toEqual({ shipmentId: 7, items, requestKey: 'k1', details })
  const act: HandoverDetails = { sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }
  await importerStockApi.handOver(7, items, 'k2', act)
  expect(JSON.parse(sent().body as string)).toEqual({ shipmentId: 7, items, requestKey: 'k2', details: act })
})

describe.each([
  ['circulate', importerStockApi.circulate, importerStockApi.circulateByKey, '/api/marking/importer-stock/circulate'],
  ['handOver', importerStockApi.handOver, importerStockApi.handOverByKey, '/api/marking/importer-stock/hand-over'],
] as const)('importerStockApi.%s', (_, run, byKey, path) => {
  it('POST позиций и ключа; ответ — операция, нет состава (null) — пустой', async () => {
    fetchMock.mockResolvedValue(json(operation, 201))
    expect(await run(7, [{ fileId: 1, sourceRow: 5, count: 60 }], 'k1')).toEqual(operation)
    const request = sent()
    expect(request.url).toBe(path)
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body as string)).toEqual({ shipmentId: 7, items: [{ fileId: 1, sourceRow: 5, count: 60 }], requestKey: 'k1' })

    fetchMock.mockResolvedValue(json({ ...operation, items: null }))
    expect((await run(7, [{ fileId: 1, sourceRow: 5, count: 60 }], 'k1')).items).toEqual([])
  })

  it('администратор за отключённого импортёра: importer — в адресе действия и поиска по ключу, а не в теле', async () => {
    fetchMock.mockImplementation(async () => json(operation, 201))
    await run(7, [{ fileId: 1, sourceRow: 5, count: 60 }], 'k1', undefined, 9)
    expect(sent()).toMatchObject({ url: `${path}?importer=9`, method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ shipmentId: 7, items: [{ fileId: 1, sourceRow: 5, count: 60 }], requestKey: 'k1' })
    expect(await byKey('k 1', 9)).toEqual(operation)
    expect(sent()).toMatchObject({ url: `${path}/by-key/k%201?importer=9`, method: 'GET' })
  })

  it('409 — status и сообщение сервера; список нехватки из error.short тела — в short ошибки', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Кодов меньше, чем выбрано' } }, 409))
    const plain = await run(7, [{ fileId: 1, sourceRow: 5, count: 900 }]).catch((reason) => reason)
    expect(plain).toMatchObject({ status: 409, message: 'Кодов меньше, чем выбрано' })
    expect(plain.short).toBeUndefined()

    fetchMock.mockResolvedValue(json({ error: { message: 'Кодов меньше, чем выбрано', short: [{ fileId: 1, sourceRow: 5, stock: 12 }] } }, 409))
    await expect(run(7, [{ fileId: 1, sourceRow: 5, count: 900 }])).rejects.toMatchObject({ status: 409, short: [{ fileId: 1, sourceRow: 5, stock: 12 }] })
  })

  it('по ключу: 200 — операция, 404 — null (с кодом not_found — бросает), прочие ошибки — бросает', async () => {
    fetchMock.mockResolvedValue(json({ ...operation, items: null }))
    expect(await byKey('k 1')).toEqual({ ...operation, items: [] })
    expect(sent()).toMatchObject({ url: `${path}/by-key/k%201`, method: 'GET' })

    fetchMock.mockResolvedValue(json({ error: { message: 'Не найдено' } }, 404))
    expect(await byKey('k1')).toBeNull()
    fetchMock.mockResolvedValue(json({ error: { code: 'not_found', message: 'Не найдено' } }, 404))
    await expect(byKey('k1')).rejects.toMatchObject({ status: 404 })
    fetchMock.mockResolvedValue(json({ error: { message: 'Ошибка сервера' } }, 502))
    await expect(byKey('k1')).rejects.toMatchObject({ status: 502 })
  })
})
