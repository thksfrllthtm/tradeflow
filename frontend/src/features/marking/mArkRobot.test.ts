// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// Скрипт робота лежит в public и выполняется на m-ark.asia; здесь — его текст, выполненный в jsdom.
import source from '../../../public/m-ark-robot.js?raw'

type Draft = { id: number; article: string; color: string; sizes: { size: string; quantity: number }[]; sheetStatus: string; editable: boolean; conformityDoc: unknown; manufacturer: unknown; sizeClassification: unknown[] }
type Row = { sourceRow: number; article: string; color: string; sizes: string[]; conformityDoc: unknown; manufacturer: unknown; sizeClassification: unknown[] | null; problems?: string[] }
type Entry = { article: string; color: string; reason: string }
type Summary = { filled: Entry[]; already: Entry[]; skipped: Entry[]; problems: Entry[]; errors: Entry[]; stopped: string }
type Robot = {
  normalizeKey: (text: string) => string
  normalizeSize: (size: string) => string
  matchRows: (rows: Row[], drafts: Draft[]) => { pairs: { row: Row; draft: Draft }[]; skipped: { row: Row; reason: string }[] }
  buildPatch: (row: Row, draft: Draft, overwrite: boolean) => Record<string, unknown>
  run: (text: string, options?: { overwrite?: boolean }) => Promise<Summary>
}
const win = window as unknown as { EtlMarkRobot: Robot; __etlMarkRobotNoAutoOpen?: boolean }
let robot: Robot

beforeAll(() => {
  win.__etlMarkRobotNoAutoOpen = true
  new Function(source)()
  robot = win.EtlMarkRobot
})

const doc = { number: 'ЕАЭС N RU Д-CN.01', issuedAt: '2026-07-10', expiresAt: '2028-07-13' }
const maker = { name: 'Фабрика', taxId: '123', address: 'Китай' }
const classes = [{ size: '36', category: '301811', tnved: '6403911100', gpc: '10001076' }, { size: '40-41', category: '301811', tnved: '6403919600', gpc: '10001076' }]

const draft = (extra: Partial<Draft> = {}): Draft => ({
  id: 1, article: 'TEST-001', color: 'Черный', sizes: [{ size: '36', quantity: 1 }, { size: '40/41', quantity: 2 }],
  sheetStatus: 'DRAFT', editable: true, conformityDoc: null, manufacturer: null, sizeClassification: [], ...extra,
})
const row = (extra: Partial<Row> = {}): Row => ({
  sourceRow: 2, article: 'TEST-001', color: 'Черный', sizes: ['36', '40-41'], conformityDoc: doc, manufacturer: maker, sizeClassification: classes, ...extra,
})

describe('робот m-ark: чистые функции', () => {
  it('нормализация: регистр, ё, пробелы; «40/41» и «40–41» = «40-41»', () => {
    expect(robot.normalizeKey('  Тёмно   Синий ')).toBe('темно синий')
    expect(robot.normalizeSize('40/41')).toBe('40-41')
    expect(robot.normalizeSize('40 – 41')).toBe('40-41')
  })

  it('совпадение по артикулу, цвету и набору размеров', () => {
    const { pairs, skipped } = robot.matchRows([row({ article: ' test-001 ', color: 'чёрный' })], [draft()])
    expect(pairs).toHaveLength(1)
    expect(skipped).toHaveLength(0)
  })

  it('другой набор размеров — не совпадает', () => {
    const { pairs, skipped } = robot.matchRows([row({ sizes: ['36'] })], [draft()])
    expect(pairs).toHaveLength(0)
    expect(skipped[0].reason).toContain('Не найден черновик')
  })

  it('два черновика на одну строку и две строки на один черновик — пропуск', () => {
    expect(robot.matchRows([row()], [draft(), draft({ id: 2 })]).skipped[0].reason).toContain('Несколько совпадений')
    const twins = robot.matchRows([row(), row({ sourceRow: 3 })], [draft()])
    expect(twins.pairs).toHaveLength(0)
    expect(twins.skipped.map((item) => item.reason)).toEqual([expect.stringContaining('Несколько совпадений'), expect.stringContaining('Несколько совпадений')])
  })

  it('buildPatch: пустые поля заполняются, размер — как в черновике', () => {
    expect(robot.buildPatch(row(), draft(), false)).toEqual({
      conformityDoc: doc,
      manufacturer: maker,
      sizeClassification: [{ ...classes[0] }, { ...classes[1], size: '40/41' }],
    })
  })

  it('buildPatch: заполненное не трогается без флажка и перезаписывается с флажком', () => {
    const filled = draft({ conformityDoc: { number: 'старый' }, manufacturer: { name: 'старый' }, sizeClassification: [{ size: '36', tnved: '1' }] })
    expect(robot.buildPatch(row(), filled, false)).toEqual({})
    expect(Object.keys(robot.buildPatch(row(), filled, true))).toEqual(['conformityDoc', 'manufacturer', 'sizeClassification'])
    // Документ без номера и пустая классификация (без tnved) считаются пустыми.
    expect(Object.keys(robot.buildPatch(row(), draft({ conformityDoc: { number: '' }, sizeClassification: [{ size: '36' }] }), false))).toEqual(['conformityDoc', 'manufacturer', 'sizeClassification'])
  })

  it('buildPatch: null в наших данных в тело не попадает', () => {
    expect(robot.buildPatch(row({ conformityDoc: null, sizeClassification: null }), draft(), false)).toEqual({ manufacturer: maker })
  })
})

describe('робот m-ark: весь цикл', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const input = (rows: Row[]) => JSON.stringify({ etlMarkRobot: 1, file: 'заказ.xlsx', rows })
  const drafts = [
    draft(),
    draft({ id: 2, article: 'TEST-002', sizes: [{ size: '38', quantity: 1 }], manufacturer: { name: 'Уже есть' } }),
    draft({ id: 3, article: 'TEST-003', sizeClassification: [], editable: false }),
  ]
  const rows = [
    row(),
    row({ sourceRow: 3, article: 'TEST-002', sizes: ['38'], sizeClassification: [{ size: '38', category: '301811', tnved: '6403919600', gpc: '10001076' }], problems: ['Нет кода для мужской'] }),
    row({ sourceRow: 4, article: 'TEST-003' }),
  ]
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    localStorage.setItem('accessToken', 'tok')
    localStorage.setItem('currentCompanyId', '77')
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init || init.method === 'GET') return json({ data: drafts, total: drafts.length })
      return json({})
    })
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')

  it('два PATCH с ожидаемыми телами и companyId; не черновик не трогается; problems в итоге', async () => {
    const summary = await robot.run(input(rows))

    const [get] = fetchMock.mock.calls[0]
    expect(get).toBe('https://api.m-ark.asia/v2/orders?sheetStatus=DRAFT&skip=0&limit=50&companyId=77')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok')
    expect(patches().map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([
      ['https://api.m-ark.asia/v2/orders/1?companyId=77', { conformityDoc: doc, manufacturer: maker, sizeClassification: [classes[0], { ...classes[1], size: '40/41' }] }],
      ['https://api.m-ark.asia/v2/orders/2?companyId=77', { conformityDoc: doc, sizeClassification: [{ size: '38', category: '301811', tnved: '6403919600', gpc: '10001076' }] }],
    ])
    expect(summary.filled).toHaveLength(2)
    expect(summary.skipped).toEqual([{ article: 'TEST-003', color: 'Черный', reason: expect.stringContaining('недоступна для правки') }])
    expect(summary.problems).toEqual([{ article: 'TEST-002', color: 'Черный', reason: 'Нет кода для мужской' }])
  })

  it('401 при загрузке черновиков — остановка без PATCH', async () => {
    fetchMock.mockResolvedValue(json({}, 401))

    await expect(robot.run(input(rows))).rejects.toThrow('Вход в m-ark.asia истёк')
    expect(patches()).toHaveLength(0)
  })

  it('401 на PATCH — работа остановлена, итог с причиной', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'PATCH' ? json({}, 401) : json({ data: drafts, total: drafts.length }))

    const summary = await robot.run(input(rows))

    expect(summary.stopped).toContain('Вход в m-ark.asia истёк')
    expect(summary.filled).toHaveLength(0)
  })

  it('не данные робота и нет входа — понятные сообщения, запросов нет', async () => {
    await expect(robot.run('{"rows":[]}')).rejects.toThrow('Это не данные для робота')
    localStorage.removeItem('accessToken')
    await expect(robot.run(input(rows))).rejects.toThrow('Откройте m-ark.asia и войдите')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
