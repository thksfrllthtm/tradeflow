import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkingRow, markingApi } from './markingApi'

// Настоящий markingApi.check: сеть подменена — fetch возвращает заготовленный ответ, форма разбирается из вызова.
const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ remarks: [], checked: 1, ai: { used: ['first'], error: '' } }), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

const rows: MarkingRow[] = [
  { sourceRow: 5, cells: {
    upper: { source: 'иск. кожа', value: 'Искусственная кожа', status: 'ai', by: 'DeepSeek', options: ['Искусственная кожа', 'Текстиль'], note: 'ИИ не уверен' },
    sizes: { source: '36-40', value: '36-2, 37-4', status: 'ok' },
  } },
  { sourceRow: 7, cells: { upper: { source: '', value: '', status: 'ask' } } },
]

// Форма последнего запроса.
function sentForm() {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
  expect(url).toBe('/api/marking/check')
  expect(init.method).toBe('POST')
  return init.body as FormData
}

describe('markingApi.check', () => {
  it('rows — JSON с номером строки и ячейками: только source, value, status', async () => {
    const result = await markingApi.check(rows)

    expect(result).toEqual({ remarks: [], checked: 1, ai: { used: ['first'], error: '' } })
    const form = sentForm()
    expect(JSON.parse(form.get('rows') as string)).toEqual([
      { sourceRow: 5, cells: {
        upper: { source: 'иск. кожа', value: 'Искусственная кожа', status: 'ai' },
        sizes: { source: '36-40', value: '36-2, 37-4', status: 'ok' },
      } },
      { sourceRow: 7, cells: { upper: { source: '', value: '', status: 'ask' } } },
    ])
    expect(form.has('file')).toBe(false)
    expect(form.has('sheet')).toBe(false)
  })

  it.each(['заказ.xlsx', 'ЗАКАЗ.XLSX'])('файл %s — в форме file и sheet', async (name) => {
    await markingApi.check(rows, new File(['xlsx'], name), 'Лист1')

    const form = sentForm()
    expect((form.get('file') as File).name).toBe(name)
    expect(form.get('sheet')).toBe('Лист1')
    expect(form.has('rows')).toBe(true)
  })

  it('файл .xls — только rows (фото из .xls сервер не читает)', async () => {
    await markingApi.check(rows, new File(['xls'], 'заказ.xls'), 'Лист1')

    const form = sentForm()
    expect([...form.keys()]).toEqual(['rows'])
  })

  it('ошибка сервера {error:{message}} — исключение с этим текстом', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'ИИ выключен: проверка недоступна', field: 'ai' } }), { status: 400 }))

    await expect(markingApi.check(rows)).rejects.toThrow('ИИ выключен: проверка недоступна')
  })

  it('ошибка сервера без тела — общий текст', async () => {
    fetchMock.mockResolvedValue(new Response('Bad Gateway', { status: 502 }))

    await expect(markingApi.check(rows)).rejects.toThrow('Не удалось проверить таблицу')
  })
})

describe('markingApi.changeAiSettings', () => {
  // Тело последнего запроса PUT /api/marking/ai.
  function sentBody() {
    const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
    expect(url).toBe('/api/marking/ai')
    expect(init.method).toBe('PUT')
    return JSON.parse(init.body as string)
  }

  it('без моделей — только переключатели', async () => {
    await markingApi.changeAiSettings(true, false)

    expect(sentBody()).toEqual({ firstEnabled: true, secondEnabled: false })
  })

  it('с моделью слота — только заданная модель', async () => {
    await markingApi.changeAiSettings(false, true, { secondModel: 'deepseek-flash' })

    expect(sentBody()).toEqual({ firstEnabled: false, secondEnabled: true, secondModel: 'deepseek-flash' })
  })
})
