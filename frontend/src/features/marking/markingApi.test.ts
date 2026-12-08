import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkingRow, markingApi } from './markingApi'

// Настоящий markingApi: сеть подменена — fetch возвращает заготовленный ответ, запрос разбирается из вызова.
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

const rows: MarkingRow[] = [
  { sourceRow: 5, cells: { upper: { source: 'иск. кожа', value: 'Искусственная кожа', status: 'ai', by: 'DeepSeek', options: ['Текстиль'], note: 'ИИ не уверен' } } },
]

describe('markingApi.saveFile', () => {
  it('PUT листа и строк целиком; без remarks — поля нет (замечания на сервере не трогаются)', async () => {
    await markingApi.saveFile(12, 'Лист1', rows)

    const request = sent()
    expect(request.url).toBe('/api/marking/files/12')
    expect(request.method).toBe('PUT')
    expect(JSON.parse(request.body as string)).toEqual({ sheet: 'Лист1', rows })
  })

  it('с remarks — заменяет список неразобранных', async () => {
    await markingApi.saveFile(12, 'Лист1', rows, [])

    expect(JSON.parse(sent().body as string)).toEqual({ sheet: 'Лист1', rows, remarks: [] })
  })

  it('ответ 200 — строки после пересчёта правила; старый сервер (204 без тела) или ответ без rows — undefined', async () => {
    fetchMock.mockResolvedValue(json({ rows }))
    expect(await markingApi.saveFile(12, 'Лист1', rows)).toEqual(rows)

    fetchMock.mockResolvedValue(json({}))
    expect(await markingApi.saveFile(12, 'Лист1', rows)).toBeUndefined()

    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await markingApi.saveFile(12, 'Лист1', rows)).toBeUndefined()
  })
})

describe('markingApi.takeCreated', () => {
  it('ответ создания (с итогом ИИ) забирается один раз и только по своему id', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [],
      ai: { used: [], error: 'таймаут DeepSeek' } }, 201))
    await markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'), 'ТОО Ромашка')

    expect(markingApi.takeCreated(13)).toBeUndefined()
    expect(markingApi.takeCreated(12)).toMatchObject({ id: 12, ai: { used: [], error: 'таймаут DeepSeek' } })
    expect(markingApi.takeCreated(12)).toBeUndefined()
  })
})

describe('markingApi.file', () => {
  it('404 — ошибка со status 404 и понятным текстом', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'not found' } }, 404))

    await expect(markingApi.file(12)).rejects.toMatchObject({ status: 404, message: 'Файл не найден: его удалили или ссылка неверная' })
  })

  it('старый сервер без новых полей — запасные значения', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }))

    expect(await markingApi.file(12)).toMatchObject({ ai: { used: [], error: '' }, check: null, exportedAt: null, hasSource: false, photoKinds: true })
  })

  it('photoKinds: false от сервера сохраняется', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [], photoKinds: false }))

    expect((await markingApi.file(12)).photoKinds).toBe(false)
  })
})

describe('markingApi.photoKinds', () => {
  it('POST без тела на photo-kinds; ответ нормализуется как файл', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', rows }))

    expect(await markingApi.photoKinds(12)).toMatchObject({ id: 12, rows, fields: [], ai: { used: [], error: '' }, check: null, hasSource: false })
    const request = sent()
    expect(request.url).toBe('/api/marking/files/12/photo-kinds')
    expect(request.method).toBe('POST')
    expect(request.body).toBeUndefined()
  })
})

describe('markingApi.files', () => {
  it('нет полей в строке списка — нули, false и пустые строки', async () => {
    fetchMock.mockResolvedValue(json([{ id: 3, name: 'заказ.xlsx' }]))

    expect(await markingApi.files()).toEqual([{ id: 3, name: 'заказ.xlsx', client: '', sheet: '', rows: 0, ready: 0, ask: 0, checked: false, remarks: 0,
      checkedRows: 0, sent: 0, processing: 0, received: 0,
      exportedAt: null, hasSource: false, createdByName: '', createdAt: '' }])
  })
})

describe('markingApi.createFile', () => {
  it('multipart: file, клиент и лист', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }, 201))

    const created = await markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'), 'ТОО Ромашка', 'Лист1')

    expect(created.id).toBe(12)
    const request = sent()
    expect(request.url).toBe('/api/marking/files')
    expect(request.method).toBe('POST')
    const form = request.body as FormData
    expect((form.get('file') as File).name).toBe('заказ.xlsx')
    expect(form.get('client')).toBe('ТОО Ромашка')
    expect(form.get('sheet')).toBe('Лист1')
  })

  it('ошибка сервера без тела — общий текст', async () => {
    fetchMock.mockResolvedValue(new Response('Bad Gateway', { status: 502 }))

    await expect(markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'), 'ТОО Ромашка')).rejects.toThrow('Не удалось разобрать файл')
  })
})

describe('markingApi.setClient', () => {
  it('PUT клиента заказа; ответ 204 — undefined', async () => {
    expect(await markingApi.setClient(12, 'ТОО Ромашка')).toBeUndefined()

    const request = sent()
    expect(request.url).toBe('/api/marking/files/12/client')
    expect(request.method).toBe('PUT')
    expect(JSON.parse(request.body as string)).toEqual({ client: 'ТОО Ромашка' })
  })
})

describe('markingApi.changeAiSettings', () => {
  // Тело последнего запроса PUT /api/marking/ai.
  function sentBody() {
    const request = sent()
    expect(request.url).toBe('/api/marking/ai')
    expect(request.method).toBe('PUT')
    return JSON.parse(request.body as string)
  }

  it('без моделей — только переключатели', async () => {
    fetchMock.mockResolvedValue(json({}))
    await markingApi.changeAiSettings(true, false)

    expect(sentBody()).toEqual({ firstEnabled: true, secondEnabled: false })
  })

  it('с моделью слота — только заданная модель', async () => {
    fetchMock.mockResolvedValue(json({}))
    await markingApi.changeAiSettings(false, true, { secondModel: 'deepseek-flash' })

    expect(sentBody()).toEqual({ firstEnabled: false, secondEnabled: true, secondModel: 'deepseek-flash' })
  })

  it('с настройками оценки по фото — шлются вместе с переключателями', async () => {
    fetchMock.mockResolvedValue(json({}))
    await markingApi.changeAiSettings(true, false, { photoEnabled: false, photoModel: 'claude-haiku-5-5' })

    expect(sentBody()).toEqual({ firstEnabled: true, secondEnabled: false, photoEnabled: false, photoModel: 'claude-haiku-5-5' })
  })
})

describe('markingApi.photos', () => {
  it('GET превью строк; адрес полного фото — по sourceRow', async () => {
    fetchMock.mockResolvedValue(json({ photos: { 6: 'data:image/jpeg;base64,AAAA' } }))

    expect(await markingApi.photos(12)).toEqual({ 6: 'data:image/jpeg;base64,AAAA' })
    expect(sent().url).toBe('/api/marking/files/12/photos')
    expect(markingApi.photoUrl(12, 6)).toBe('/api/marking/files/12/photos/6')
  })
})

describe('markingApi.robotData', () => {
  it('GET данных робота m-ark — тело как есть', async () => {
    const body = { etlMarkRobot: 1, file: 'заказ.xlsx', rows: [{ row: 2 }] }
    fetchMock.mockResolvedValue(json(body))

    expect(await markingApi.robotData(12)).toEqual(body)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/robot', method: 'GET' })
  })
})
