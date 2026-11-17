import { describe, expect, it } from 'vitest'
import { batchState, candidateNote, candidateScore, duplicateNames, findHeaderRow, guessColumns, manufacturerPatch, ntinSources, rowFilters, sendable } from './nct'
import type { NctRow } from './nctApi'

const row = (id: number, sourceRow: number, name: string, patch: Partial<NctRow> = {}): NctRow => ({
  id, sourceRow, source: { name, hsCode: '', manufacturer: '' },
  fields: { oktru: 'X', name_ru: name, name_kk: name, short_name_ru: name, country: 'Китай', measure_unit: 'Штука', quantity: '796', tnved: '', a4282e5d: '' },
  oktruCandidates: [], oktruState: 'done', oktruConfirmed: true, oktruName: '', requestId: null, status: 'draft', ntin: '', productUrl: '',
  statusDetail: {}, duplicates: [], error: '', updatedAt: '', ...patch,
})

describe('duplicateNames', () => {
  it('отмечает строки с одинаковым name_ru без учёта регистра и пробелов по краям', () => {
    const result = duplicateNames([row(1, 11, 'Сверло X'), row(2, 12, 'сверло x '), row(3, 13, 'Бита')])
    expect(result.get(1)).toEqual([12])
    expect(result.get(2)).toEqual([11])
    expect(result.has(3)).toBe(false)
  })
})

describe('ntinSources', () => {
  it('называет строку партии, чью карточку взяла заявка; 0 — карточка не из партии', () => {
    const result = ntinSources([
      row(1, 19, 'Дрель', { status: 'completed', ntin: 'A' }), row(2, 22, 'Дрель', { status: 'existingProductSelected', ntin: 'A' }),
      row(3, 30, 'Нож', { status: 'existingProductSelected', ntin: 'B' }),
    ])
    expect([...result]).toEqual([[2, 19], [3, 0]])
  })
})

describe('manufacturerPatch', () => {
  it('меняет производителя и в наименованиях, где он стоит', () => {
    const fields = { ...row(1, 19, 'Сабвуферы Zunlang Factory').fields, short_name_ru: 'Сабвуферы', a4282e5d: 'Zunlang Factory' }
    expect(manufacturerPatch(fields, 'Zunlang Factory Co., Ltd.')).toEqual({
      a4282e5d: 'Zunlang Factory Co., Ltd.', name_ru: 'Сабвуферы Zunlang Factory Co., Ltd.', name_kk: 'Сабвуферы Zunlang Factory Co., Ltd.',
    })
  })
  it('без прежнего производителя наименования не трогает', () => {
    expect(manufacturerPatch(row(1, 19, 'Сабвуферы').fields, 'X Ltd.')).toEqual({ a4282e5d: 'X Ltd.' })
  })
})

describe('guessColumns', () => {
  it('находит колонки инвойса 357-72', () => {
    const headers = ['№', 'HC code', 'Наименование товара / 品名', 'Количество мест / 装车件数', 'Колонка 10', 'марка', 'модель', 'производитель']
    expect(guessColumns(headers)).toEqual({ name: 2, hsCode: 1, manufacturer: 7 })
  })
})

describe('sendable', () => {
  it('нужен подтверждённый ОКТРУ и статус, где НКТ принимает правку', () => {
    expect(sendable(row(1, 1, 'a'))).toBe(true)
    expect(sendable(row(1, 1, 'a', { oktruConfirmed: false }))).toBe(false)
    expect(sendable(row(1, 1, 'a', { status: 'onModeration' }))).toBe(false)
    expect(sendable(row(1, 1, 'a', { status: 'underRevision', duplicates: [{ orderNumber: 1, name: '', brand: '', gtin: '', ntin: '1', similarity: 90 }] }))).toBe(false)
  })
})

describe('findHeaderRow', () => {
  it('находит строку заголовков под шапкой инвойса (как «Копия 357-72(1)»: таблица с 16-й строки)', () => {
    const headers = ['Колонка 1', 'Колонка 2', 'Колонка 3', 'Колонка 4']
    const rows: { sourceRow: number; values: Record<string, string> }[] = [
      { sourceRow: 3, values: { 'Колонка 3': 'Инвойс / 发票: 357-72' } },
      { sourceRow: 5, values: { 'Колонка 3': 'Грузоотправитель', 'Колонка 4': 'Huairen Tuobo Porcelain' } },
      { sourceRow: 16, values: { 'Колонка 1': '№', 'Колонка 2': 'HC code', 'Колонка 3': 'Наименование товара / 品名', 'Колонка 4': 'производитель' } },
      { sourceRow: 17, values: { 'Колонка 1': '1', 'Колонка 2': '8205598099', 'Колонка 3': 'Ручной инструмент' } },
    ]
    expect(findHeaderRow(headers, rows)).toBe(16)
    expect(findHeaderRow(headers, rows.slice(0, 2))).toBeNull()
  })
})

describe('rowFilters', () => {
  const tab = (value: string, item: NctRow) => rowFilters.find((filter) => filter.value === value)!.test(item)
  it('раскладывает строки по шагам работы', () => {
    const check = row(1, 1, 'a', { oktruConfirmed: false })
    const ready = row(2, 2, 'b')
    const onModeration = row(3, 3, 'c', { requestId: 10, status: 'onModeration' })
    const remarks = row(4, 4, 'd', { requestId: 11, status: 'underRevision' })
    const done = row(5, 5, 'e', { requestId: 12, status: 'completed', ntin: '0200121958529' })
    const failed = row(6, 6, 'f', { error: 'НКТ (422): Неверный ОКТРУ' })
    expect([check, ready, onModeration, remarks, done, failed].map((item) => rowFilters.filter((filter) => filter.value !== 'all' && filter.test(item)).map((filter) => filter.value)))
      .toEqual([['check'], ['ready'], ['nkt'], ['action'], ['done'], ['action']])
    expect(tab('all', done)).toBe(true)
  })
})

describe('candidateScore и candidateNote', () => {
  it('у поиска по словам уверенность не показывается, у ИИ — с объяснением', () => {
    const search = { code: '1', name: 'Сверла', confidence: 30, reason: 'Совпадение по словам наименования', source: 'search' as const }
    const ai = { ...search, confidence: 95, reason: 'это сверло по металлу', source: 'ai' as const }
    expect(candidateScore(search)).toBeUndefined()
    expect(candidateScore(ai)).toBe(95)
    expect(candidateNote(search)).toBe('совпадение по словам наименования')
    expect(candidateNote(ai)).toBe('ИИ: это сверло по металлу')
  })
})

describe('batchState', () => {
  it('сначала то, что ждёт сотрудника, потом НКТ, потом «Выполнено»', () => {
    expect(batchState({ rows: 3, sent: 3, completed: 1, attention: 1 })).toEqual({ tone: 'warn', label: 'Нужно действие', count: 1 })
    expect(batchState({ rows: 3, sent: 3, completed: 1, attention: 0 })).toEqual({ tone: 'info', label: 'В НКТ', count: 2 })
    expect(batchState({ rows: 1, sent: 1, completed: 1, attention: 0 })).toEqual({ tone: 'ok', label: 'Выполнено' })
    expect(batchState({ rows: 2, sent: 0, completed: 0, attention: 0 })).toEqual({ tone: '', label: 'Не отправлено' })
  })
})
