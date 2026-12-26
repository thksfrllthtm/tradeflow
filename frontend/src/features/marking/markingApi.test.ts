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

  it('с remarks — заменяет список неразобранных; changed и removed — что изменил и удалил человек', async () => {
    await markingApi.saveFile(12, 'Лист1', rows, [], [2], [])

    expect(JSON.parse(sent().body as string)).toEqual({ sheet: 'Лист1', rows, remarks: [], changed: [2], removed: [] })
  })

  it('ответ 200 — строки после пересчёта правила и stale; старый сервер (204 без тела) — undefined', async () => {
    fetchMock.mockResolvedValue(json({ rows, stale: true }))
    expect(await markingApi.saveFile(12, 'Лист1', rows)).toEqual({ rows, stale: true })

    fetchMock.mockResolvedValue(json({}))
    expect((await markingApi.saveFile(12, 'Лист1', rows))?.rows).toBeUndefined()

    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await markingApi.saveFile(12, 'Лист1', rows)).toBeUndefined()
  })
})

describe('markingApi.file', () => {
  it('404 — ошибка со status 404 и понятным текстом', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'not found' } }, 404))

    await expect(markingApi.file(12)).rejects.toMatchObject({ status: 404, message: 'Файл не найден: его удалили или ссылка неверная' })
  })

  it('пока файл обрабатывается, у ячеек-вопросов нет пояснения («ИИ не ответил»); обработан — есть', async () => {
    const rows = [{ sourceRow: 2, cells: { kind: { source: 'кеды', value: '', status: 'ask', note: 'ИИ не ответил' }, size: { source: '36', value: '36', status: 'fixed', note: 'исправлено' } } }]
    const notes = async (parsing: boolean) => {
      fetchMock.mockResolvedValue(json({ id: 12, rows, parsing }))
      const { cells } = (await markingApi.file(12)).rows[0]
      return [cells.kind.note, cells.size.note]
    }
    expect(await notes(true)).toEqual([undefined, 'исправлено'])
    expect(await notes(false)).toEqual(['ИИ не ответил', 'исправлено'])
  })

  it('старый сервер без новых полей — запасные значения', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }))

    expect(await markingApi.file(12)).toMatchObject({ ai: { used: [], error: '' }, check: null, hasSource: false, photoKinds: true, sent: false, createdBy: null, returnedAt: null,
      clientOrder: false, marksOpenedAt: null, clientId: null, clientName: '', importerId: null, importerName: '', free: false })
  })

  it('кто ведёт заказ и свободен ли он — из ответа', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [], importerId: 8, importerName: 'Импортер', free: true }))

    expect(await markingApi.file(12)).toMatchObject({ importerId: 8, importerName: 'Импортер', free: true })
  })

  it('photoKinds: false от сервера сохраняется', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [], photoKinds: false }))

    expect((await markingApi.file(12)).photoKinds).toBe(false)
  })

  it('rulesApplied: старый сервер без поля — true, false от сервера сохраняется', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }))
    expect((await markingApi.file(12)).rulesApplied).toBe(true)

    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [], rulesApplied: false }))
    expect((await markingApi.file(12)).rulesApplied).toBe(false)
  })
})

describe('markingApi.photoNames и applyRules', () => {
  it('POST без тела на photo-names и rules; ответ нормализуется как файл', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', rows, rulesApplied: false }))
    expect(await markingApi.photoNames(12)).toMatchObject({ id: 12, rows, fields: [], ai: { used: [], error: '' }, check: null, rulesApplied: false })
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/photo-names', method: 'POST', body: undefined })

    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', rows, rulesApplied: true }))
    expect(await markingApi.applyRules(12)).toMatchObject({ id: 12, rows, fields: [], rulesApplied: true })
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/rules', method: 'POST', body: undefined })
  })

  it('400 у applyRules — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Впишите наименование: пустых строк — 2' } }, 400))

    await expect(markingApi.applyRules(12)).rejects.toThrow('Впишите наименование: пустых строк — 2')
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

    expect(await markingApi.files()).toEqual([{ id: 3, name: 'заказ.xlsx', sheet: '', rows: 0, ready: 0, waiting: 0, ask: 0, checked: false, remarks: 0,
      checkedRows: 0, sent: 0, processing: 0, received: 0, rejected: 0,
      hasSource: false, createdBy: null, returnedAt: null, createdByName: '', clientId: null, clientName: '', createdAt: '', updatedAt: '', aiSkipped: false, shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, editAsked: 0, editOpen: 0, rowsAsked: 0, clientNoLogin: false, marksOpened: false, clientWaiting: 0, parsing: false, direct: 0, importerWaiting: 0, toCirculate: 0, toHand: 0, importerActs: false, importerId: null, importerName: '', free: false }])
  })

  it('кто ведёт заказ и свободен ли он — из ответа', async () => {
    fetchMock.mockResolvedValue(json([{ id: 3, name: 'а.xlsx', importerId: 8, importerName: 'Импортер', free: false }, { id: 4, name: 'б.xlsx', free: true }]))

    expect((await markingApi.files()).map(({ importerId, importerName, free }) => ({ importerId, importerName, free })))
      .toEqual([{ importerId: 8, importerName: 'Импортер', free: false }, { importerId: null, importerName: '', free: true }])
  })

  it('waiting — из ответа; старый сервер без поля — rows − ready', async () => {
    fetchMock.mockResolvedValue(json([{ id: 3, name: 'а.xlsx', rows: 5, ready: 5, sent: 5, waiting: 4 }, { id: 4, name: 'б.xlsx', rows: 7, ready: 3 },
      { id: 5, name: 'в.xlsx', rows: 2 }]))

    expect((await markingApi.files()).map((item) => item.waiting)).toEqual([4, 4, 2])
  })

  it('aiSkipped — из ответа; нет поля — false', async () => {
    fetchMock.mockResolvedValue(json([{ id: 3, name: 'а.xlsx', aiSkipped: true }, { id: 4, name: 'б.xlsx', aiSkipped: false }, { id: 5, name: 'в.xlsx' }]))

    expect((await markingApi.files()).map((item) => item.aiSkipped)).toEqual([true, false, false])
  })

  it('applied — из ответа; нет поля — 0', async () => {
    fetchMock.mockResolvedValue(json([{ id: 3, name: 'а.xlsx', applied: 4 }, { id: 4, name: 'б.xlsx' }]))

    expect((await markingApi.files()).map((item) => item.applied)).toEqual([4, 0])
  })
})

describe('markingApi: коды строки', () => {
  it('setApplied — POST {applied} на rows/:row/applied; ответ нормализуется как файл', async () => {
    const applied = [{ ...rows[0], applied: true }]
    fetchMock.mockImplementation(async () => json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', rows: applied }))

    expect(await markingApi.setApplied(12, 5, true)).toMatchObject({ id: 12, rows: applied, fields: [], check: null, codePath: {} })
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/rows/5/applied', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ applied: true })

    await markingApi.setApplied(12, 5, false)
    expect(JSON.parse(sent().body as string)).toEqual({ applied: false })
  })

  it('setApplied: 409 — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Коды строки уже отправлены' } }, 409))

    await expect(markingApi.setApplied(12, 5, false)).rejects.toThrow('Коды строки уже отправлены')
  })

  it('rowCodesUrl — адрес Excel кодов строки', () => {
    expect(markingApi.rowCodesUrl(12, 5)).toBe('/api/marking/files/12/rows/5/codes.xlsx')
  })

  it('setAppliedRows — POST {rows, applied} на rows/applied; ответ нормализуется как файл; 409 — сообщение сервера', async () => {
    const applied = [{ ...rows[0], applied: true }]
    fetchMock.mockImplementation(async () => json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', rows: applied }))

    expect(await markingApi.setAppliedRows(12, [2, 5], true)).toMatchObject({ id: 12, rows: applied, fields: [], check: null, codePath: {} })
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/rows/applied', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ rows: [2, 5], applied: true })

    fetchMock.mockResolvedValue(json({ error: { message: 'Коды строки 5 уже отправлены' } }, 409))
    await expect(markingApi.setAppliedRows(12, [5], false)).rejects.toThrow('Коды строки 5 уже отправлены')
  })

  it('codesUrl — один Excel кодов строк: номера через запятую', () => {
    expect(markingApi.codesUrl(12, [2, 5, 7])).toBe('/api/marking/files/12/codes.xlsx?rows=2,5,7')
  })
})

describe('markingApi.clients', () => {
  it('GET /api/marking/clients; не список — пусто', async () => {
    fetchMock.mockResolvedValue(json([{ id: 5, name: 'ИП Сёмин' }]))
    expect(await markingApi.clients()).toEqual([{ id: 5, name: 'ИП Сёмин' }])
    expect(sent()).toMatchObject({ url: '/api/marking/clients', method: 'GET' })

    fetchMock.mockResolvedValue(json(null))
    expect(await markingApi.clients()).toEqual([])
  })
})

describe('markingApi.createFile', () => {
  it('multipart: file и лист, без клиента', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }, 201))

    const created = await markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'), { sheet: 'Лист1' })

    expect(created.id).toBe(12)
    const request = sent()
    expect(request.url).toBe('/api/marking/files')
    expect(request.method).toBe('POST')
    const form = request.body as FormData
    expect((form.get('file') as File).name).toBe('заказ.xlsx')
    expect(form.has('clientId')).toBe(false)
    expect(form.has('importerId')).toBe(false)
    expect(form.get('sheet')).toBe('Лист1')
  })

  it('clientId и importerId — полями формы вместе с листом', async () => {
    fetchMock.mockResolvedValue(json({ id: 12, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields: [], rows: [] }, 201))

    await markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'), { sheet: 'Лист1', clientId: 5, importerId: 8 })

    const form = sent().body as FormData
    expect(form.get('clientId')).toBe('5')
    expect(form.get('importerId')).toBe('8')
    expect(form.get('sheet')).toBe('Лист1')
  })

  it('ошибка сервера без тела — общий текст', async () => {
    fetchMock.mockResolvedValue(new Response('Bad Gateway', { status: 502 }))

    await expect(markingApi.createFile(new File(['xlsx'], 'заказ.xlsx'))).rejects.toThrow('Не удалось разобрать файл')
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

describe('markingApi.submitFile и returnFile', () => {
  it('POST без тела на submit и return', async () => {
    await markingApi.submitFile(12)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/submit', method: 'POST', body: undefined })
    await markingApi.returnFile(12)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/return', method: 'POST', body: undefined })
  })
})

describe('markingApi.withdrawFile', () => {
  it('POST без тела на withdraw', async () => {
    await markingApi.withdrawFile(12)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/withdraw', method: 'POST', body: undefined })
  })

  it('409 — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Заказ уже взят в работу или не на модерации' } }, 409))

    await expect(markingApi.withdrawFile(12)).rejects.toThrow('Заказ уже взят в работу или не на модерации')
  })
})

describe('markingApi: закрепление заказа за импортером', () => {
  it('takeFile и releaseFile — POST без тела; assignFile — PUT assignee с userId', async () => {
    await markingApi.takeFile(12)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/take', method: 'POST', body: undefined })
    await markingApi.releaseFile(12)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/release', method: 'POST', body: undefined })
    await markingApi.assignFile(12, 8)
    expect(sent()).toMatchObject({ url: '/api/marking/files/12/assignee', method: 'PUT' })
    expect(JSON.parse(sent().body as string)).toEqual({ userId: 8 })
  })

  it('409 — сообщение сервера как есть', async () => {
    fetchMock.mockResolvedValue(json({ error: { message: 'Заказ уже взял другой импортер' } }, 409))

    await expect(markingApi.takeFile(12)).rejects.toThrow('Заказ уже взял другой импортер')
  })
})

describe('markingApi: значения списков полей', () => {
  it('addOption — POST {field, value}; renameOption — PUT {field, value, to}; ответ — список поля', async () => {
    const list = { field: 'brand', options: ['Nike', 'Puma'], added: ['Puma'], value: 'Puma' }
    fetchMock.mockResolvedValue(json(list))
    expect(await markingApi.addOption('brand', 'Puma')).toEqual(list)
    expect(sent()).toMatchObject({ url: '/api/marking/options', method: 'POST' })
    expect(JSON.parse(sent().body as string)).toEqual({ field: 'brand', value: 'Puma' })

    fetchMock.mockResolvedValue(json(list))
    await markingApi.renameOption('brand', 'Puma', 'Puma Sport')
    expect(sent()).toMatchObject({ url: '/api/marking/options', method: 'PUT' })
    expect(JSON.parse(sent().body as string)).toEqual({ field: 'brand', value: 'Puma', to: 'Puma Sport' })
  })

  it('deleteOption — DELETE без тела, поле и значение в query закодированы', async () => {
    fetchMock.mockResolvedValue(json({ field: 'upper', options: [], added: [] }))
    await markingApi.deleteOption('upper', 'Иск. кожа & co')

    const request = sent()
    expect(request.method).toBe('DELETE')
    expect(request.body).toBeUndefined()
    expect(request.url).toBe('/api/marking/options?field=upper&value=%D0%98%D1%81%D0%BA.+%D0%BA%D0%BE%D0%B6%D0%B0+%26+co')
    expect(new URL(request.url, 'http://x').searchParams.get('value')).toBe('Иск. кожа & co')
  })
})

describe('markingApi: правка строки после кодов и новые строки', () => {
  const calls: [string, () => Promise<unknown>, string, string, unknown][] = [
    ['askRowEdit', () => markingApi.askRowEdit(12, 5), 'POST', '/rows/5/edit-request', undefined],
    ['cancelRowEdit', () => markingApi.cancelRowEdit(12, 5), 'DELETE', '/rows/5/edit-request', undefined],
    ['decideRowEdit, разрешить', () => markingApi.decideRowEdit(12, 5, true), 'POST', '/rows/5/edit-decision', { allow: true }],
    ['decideRowEdit, отказать', () => markingApi.decideRowEdit(12, 5, false, 'нельзя'), 'POST', '/rows/5/edit-decision', { allow: false, note: 'нельзя' }],
    ['closeRowEdit', () => markingApi.closeRowEdit(12, 5), 'DELETE', '/rows/5/edit-decision', undefined],
    ['addRow', () => markingApi.addRow(12), 'POST', '/rows', undefined],
    ['askRows', () => markingApi.askRows(12, 3), 'POST', '/rows-request', { count: 3 }],
    ['cancelRows', () => markingApi.cancelRows(12), 'DELETE', '/rows-request', undefined],
    ['decideRows, разрешить', () => markingApi.decideRows(12, true), 'POST', '/rows-decision', { allow: true }],
    ['decideRows, отказать', () => markingApi.decideRows(12, false, 'нельзя'), 'POST', '/rows-decision', { allow: false, note: 'нельзя' }],
  ]
  it.each(calls)('%s: адрес, метод и тело; ответ нормализуется как файл (без новых полей — 0 и пусто)', async (_, call, method, path, body) => {
    fetchMock.mockResolvedValue(json({ id: 12, rows }))
    expect(await call()).toMatchObject({ id: 12, rows, rowsAsked: 0, rowsNote: '', codePath: {} })
    const request = sent()
    expect([request.method, request.url]).toEqual([method, `/api/marking/files/12${path}`])
    expect(request.body === undefined ? undefined : JSON.parse(request.body as string)).toEqual(body)
  })

  it('uploadRowPhoto — multipart с полем photo; отказ — сообщение сервера, без тела — общий текст', async () => {
    const photo = new File(['x'], 'фото.png', { type: 'image/png' })
    await markingApi.uploadRowPhoto(12, 5, photo)
    const request = sent()
    expect([request.method, request.url]).toEqual(['POST', '/api/marking/files/12/rows/5/photo'])
    expect([...(request.body as FormData).entries()]).toEqual([['photo', photo]])

    fetchMock.mockResolvedValue(json({ error: { message: 'Нужна картинка JPG или PNG' } }, 400))
    await expect(markingApi.uploadRowPhoto(12, 5, photo)).rejects.toThrow('Нужна картинка JPG или PNG')
    fetchMock.mockResolvedValue(new Response(null, { status: 502 }))
    await expect(markingApi.uploadRowPhoto(12, 5, photo)).rejects.toThrow('Не удалось загрузить фото')
  })
})
