import { describe, expect, it } from 'vitest'
import {
  batchAttention, batchCommon, batchProgress, batchStage, batchState, batchTab, candidateNote, candidateScore, dateGroup, duplicateNames, errorRows,
  findHeaderRow, guessColumns, headerPlan, manufacturerPatch, neighborError, ntinSources, rowFilters, rowGroups, rowNumbers, sameErrorRows, sendable,
} from './nct'
import type { NctRow } from './nctApi'

const row = (id: number, sourceRow: number, name: string, patch: Partial<NctRow> = {}): NctRow => ({
  id, sourceRow, source: { name, hsCode: '', manufacturer: '' },
  fields: { oktru: 'X', name_ru: name, name_kk: name, short_name_ru: name, country: 'Китай', measure_unit: 'Штука', quantity: '796', tnved: '', a4282e5d: '', gtin: '' },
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
    expect(guessColumns(headers)).toEqual({ name: 2, hsCode: 1, manufacturer: 7, gtin: -1 })
  })

  it('находит колонку GTIN (обувь): GTIN, штрих-код, barcode', () => {
    for (const header of ['GTIN', 'Штрих-код / 条形码', 'Barcode', 'Bar code']) expect(guessColumns(['№', header]).gtin).toBe(1)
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
  it('подбор ОКТРУ, потом «Готово», НКТ, ожидание отправки', () => {
    expect(batchState({ rows: 3, confirmed: 2, sent: 0, completed: 0, pending: 1 })).toEqual({ tone: '', label: 'Подбор ОКТРУ' })
    expect(batchState({ rows: 3, confirmed: 3, sent: 3, completed: 1, pending: 0 })).toEqual({ tone: 'info', label: 'В НКТ' })
    expect(batchState({ rows: 1, confirmed: 1, sent: 1, completed: 1, pending: 0 })).toEqual({ tone: 'ok', label: 'Готово' })
    expect(batchState({ rows: 2, confirmed: 2, sent: 0, completed: 0, pending: 0 })).toEqual({ tone: '', label: 'Ждёт отправки' })
  })
  it('часть с NTIN, остальные подтверждены и не отправлены — «Ждёт отправки»', () => {
    expect(batchState({ rows: 3, confirmed: 3, sent: 1, completed: 1, pending: 0 })).toEqual({ tone: '', label: 'Ждёт отправки' })
  })
  it('не все ОКТРУ подтверждены и ничего не в НКТ — «Проверка ОКТРУ»', () => {
    expect(batchState({ rows: 3, confirmed: 1, sent: 0, completed: 0, pending: 0 })).toEqual({ tone: 'warn', label: 'Проверка ОКТРУ' })
  })
  it('подбор ОКТРУ важнее остальных этапов', () => {
    expect(batchState({ rows: 3, confirmed: 2, sent: 2, completed: 1, pending: 1 })).toEqual({ tone: '', label: 'Подбор ОКТРУ' })
  })
})

// Строки партии на разных шагах: проверить ОКТРУ, готова, в НКТ, с NTIN, ждёт действия.
const toCheck = (id: number) => row(id, id, `п${id}`, { oktruConfirmed: false })
const toSend = (id: number) => row(id, id, `г${id}`)
const inNkt = (id: number) => row(id, id, `н${id}`, { requestId: 100 + id, status: 'onModeration' })
const withNtin = (id: number) => row(id, id, `д${id}`, { requestId: 100 + id, status: 'completed', ntin: `02001219585${id}` })
const failed = (id: number, error = 'НКТ (422): Неверный ОКТРУ') => row(id, id, `о${id}`, { error })
const ids = (rows: NctRow[]) => rows.map((item) => item.id)

describe('rowGroups', () => {
  const tnved = (item: NctRow, code: string): NctRow => ({ ...item, fields: { ...item.fields, tnved: code } })
  it('группирует по наименованию из инвойса (без китайской части, регистра и пробелов) и ТН ВЭД, в порядке инвойса', () => {
    const groups = rowGroups([
      tnved(row(1, 30, 'Сверло / 钻头'), '8207'),
      tnved(row(2, 10, '  СВЕРЛО  '), '8207'),
      tnved(row(3, 20, 'Ключ 1/2 дюйма / 扳手'), '8204'),
      tnved(row(4, 40, 'ключ   1/2 дюйма'), '8204'),
      tnved(row(5, 50, 'Сверло'), '8208'),
    ])
    expect(groups.map((group) => ids(group.rows))).toEqual([[2, 1], [3, 4], [5]])
  })
  it('берёт наименование из инвойса, а не исправленное для НКТ', () => {
    const base = row(2, 2, 'Бита')
    const renamed: NctRow = { ...base, fields: { ...base.fields, name_ru: 'Бита крестовая PH2' } }
    expect(rowGroups([row(1, 1, 'Бита'), renamed]).map((group) => ids(group.rows))).toEqual([[1, 2]])
  })
  it('косая черта без китайского текста после неё — часть наименования', () => {
    expect(rowGroups([row(1, 1, 'Труба 3/4'), row(2, 2, 'Труба 3')]).map((group) => ids(group.rows))).toEqual([[1], [2]])
  })
  it('пустая партия — нет групп', () => {
    expect(rowGroups([])).toEqual([])
  })
})

describe('rowNumbers', () => {
  it('серия подряд — через тире, пара среди других номеров — через запятую', () => {
    expect(rowNumbers([28, 23, 24, 25, 26, 27])).toBe('23–28')
    expect(rowNumbers([31, 20, 21])).toBe('20, 21, 31')
    expect(rowNumbers([30, 29])).toBe('29–30')
    expect(rowNumbers([11, 1, 2, 3, 10])).toBe('1–3, 10, 11')
  })
  it('повторы не считаются; одиночный номер и пустой список', () => {
    expect(rowNumbers([6, 5, 5, 7, 7])).toBe('5–7')
    expect(rowNumbers([7])).toBe('7')
    expect(rowNumbers([])).toBe('')
  })
})

describe('batchCommon', () => {
  const base = row(1, 1, 'a').fields
  it('считает страны, единицы (с кодом) и производителей, сначала самые частые; пустые пропускает; регистр не различает', () => {
    const rows = [
      row(1, 1, 'a', { fields: { ...base, country: 'Китай', a4282e5d: 'Zunlang' } }),
      row(2, 2, 'b', { fields: { ...base, country: 'КИТАЙ ', a4282e5d: ' Zunlang' } }),
      row(3, 3, 'c', { fields: { ...base, country: 'Россия', measure_unit: 'Килограмм', quantity: '166', a4282e5d: 'Bosch' } }),
      row(4, 4, 'd', { fields: { ...base, country: '', measure_unit: '', a4282e5d: '' } }),
    ]
    expect(batchCommon(rows)).toEqual({
      countries: [{ value: 'Китай', count: 2 }, { value: 'Россия', count: 1 }],
      units: [{ value: 'Штука', count: 2, code: '796' }, { value: 'Килограмм', count: 1, code: '166' }],
      manufacturers: [{ value: 'Zunlang', count: 2 }, { value: 'Bosch', count: 1 }],
    })
  })
  it('при равном числе строк — по алфавиту', () => {
    const rows = [row(1, 1, 'a', { fields: { ...base, country: 'Турция' } }), row(2, 2, 'b', { fields: { ...base, country: 'Германия' } })]
    expect(batchCommon(rows).countries.map((item) => item.value)).toEqual(['Германия', 'Турция'])
  })
})

describe('errorRows', () => {
  it('строки, ждущие действия, в порядке инвойса; строка с NTIN действия не ждёт', () => {
    const rejectedWithNtin = row(5, 5, 'e', { requestId: 15, status: 'rejected', ntin: '0200121958529' })
    const remarks = row(4, 4, 'd', { requestId: 14, status: 'underRevision' })
    expect(ids(errorRows([failed(9), toSend(1), remarks, rejectedWithNtin, inNkt(2), failed(3)]))).toEqual([3, 4, 9])
  })
})

describe('neighborError', () => {
  const rows = [failed(30), toSend(20), toSend(40), failed(10)]
  it('следующая и предыдущая строка с ошибкой по номеру строки; текущая может быть без ошибки', () => {
    expect(neighborError(rows, 20, 1)?.id).toBe(30)
    expect(neighborError(rows, 20, -1)?.id).toBe(10)
    expect(neighborError(rows, 10, 1)?.id).toBe(30)
  })
  it('по кругу не переходит', () => {
    expect(neighborError(rows, 30, 1)).toBeNull()
    expect(neighborError(rows, 10, -1)).toBeNull()
    expect(neighborError(rows, 40, 1)).toBeNull()
  })
  it('неизвестная строка — null', () => {
    expect(neighborError(rows, 999, 1)).toBeNull()
  })
})

describe('sameErrorRows', () => {
  const remarks = (id: number, details: { attributeCode: string; comment: string }[]) =>
    row(id, id, `з${id}`, { requestId: 100 + id, status: 'underRevision', statusDetail: { revisionDetails: details.map((item) => ({ ...item, value: '' })) } })
  it('та же ошибка — тот же набор замечаний модератора без учёта порядка; сама строка не входит', () => {
    const a = remarks(1, [{ attributeCode: 'oktru', comment: 'Неверный ОКТРУ' }, { attributeCode: 'name_kk', comment: 'Нет перевода' }])
    const b = remarks(2, [{ attributeCode: 'name_kk', comment: 'Нет перевода' }, { attributeCode: 'oktru', comment: 'Неверный ОКТРУ' }])
    const otherComment = remarks(3, [{ attributeCode: 'oktru', comment: 'Другой ОКТРУ' }, { attributeCode: 'name_kk', comment: 'Нет перевода' }])
    const subset = remarks(4, [{ attributeCode: 'oktru', comment: 'Неверный ОКТРУ' }])
    const otherField = remarks(5, [{ attributeCode: 'tnved', comment: 'Неверный ОКТРУ' }, { attributeCode: 'name_kk', comment: 'Нет перевода' }])
    expect(ids(sameErrorRows([a, b, otherComment, subset, otherField], a))).toEqual([2])
  })
  it('без замечаний — одинаковый текст ошибки или ответа НКТ', () => {
    const a = failed(1, 'НКТ (422): Неверный ОКТРУ')
    const b = failed(2, ' НКТ (422): Неверный ОКТРУ ')
    const other = failed(3, 'НКТ (500): Внутренняя ошибка')
    const rejected = row(4, 4, 'r', { requestId: 14, status: 'rejected', statusDetail: { reason: 'НКТ (422): Неверный ОКТРУ' } })
    expect(ids(sameErrorRows([a, b, other, rejected], a))).toEqual([2, 4])
  })
  it('замечания модератора и текст ошибки — разные ошибки', () => {
    const withRemarks = remarks(1, [{ attributeCode: 'oktru', comment: 'Неверный ОКТРУ' }])
    expect(sameErrorRows([withRemarks, failed(2, 'Неверный ОКТРУ')], withRemarks)).toEqual([])
  })
  it('строки, не ждущие действия, не предлагаются', () => {
    const a = failed(1, 'Ошибка')
    const done = row(2, 2, 'x', { requestId: 12, status: 'completed', ntin: '0200121958529', error: 'Ошибка' })
    expect(sameErrorRows([a, done], a)).toEqual([])
  })
  it('ошибка про GTIN — у каждой строки своя: других строк нет (иначе один GTIN ушёл бы в несколько строк)', () => {
    const a = remarks(1, [{ attributeCode: 'gtin', comment: 'Неверный код' }])
    const b = remarks(2, [{ attributeCode: 'gtin', comment: 'Неверный код' }])
    expect(sameErrorRows([a, b], a)).toEqual([])
    const noGtin = 'Это обувь, а GTIN у строки нет — впишите GTIN в строке и отправьте снова'
    expect(sameErrorRows([failed(3, noGtin), failed(4, noGtin)], failed(3, noGtin))).toEqual([])
  })
  it('строка без ошибки — пустой результат', () => {
    const a = row(1, 1, 'a', { requestId: 11, status: 'rejected' })
    const b = row(2, 2, 'b', { requestId: 12, status: 'rejected' })
    expect(sameErrorRows([a, b], a)).toEqual([])
    expect(sameErrorRows([toSend(3), toSend(4)], toSend(3))).toEqual([])
  })
})

describe('batchStage', () => {
  it('пустая партия и партия, где у всех строк NTIN', () => {
    expect(batchStage([])).toBe('empty')
    expect(batchStage([withNtin(1), withNtin(2)])).toBe('done')
  })
  it('проверка ОКТРУ: ничего не отправлено и есть что проверять или идёт подбор', () => {
    expect(batchStage([toCheck(1), toSend(2)])).toBe('check')
    expect(batchStage([row(1, 1, 'a', { oktruState: 'pending' }), toSend(2)])).toBe('check')
  })
  it('в работе: всё проверено или что-то уже отправлено', () => {
    expect(batchStage([toSend(1), toSend(2)])).toBe('work')
    expect(batchStage([toCheck(1), inNkt(2)])).toBe('work')
    expect(batchStage([withNtin(1), toSend(2)])).toBe('work')
  })
})

describe('headerPlan', () => {
  it('все строки с NTIN — скачать', () => {
    expect(headerPlan([withNtin(1), withNtin(2)])).toEqual({ primary: { kind: 'download', count: 2 }, secondary: null, next: '' })
  })
  it('нужно действие и есть готовые — исправить, отправить, дальше проверить ОКТРУ', () => {
    expect(headerPlan([failed(1), failed(2), toSend(3), toCheck(4), inNkt(5)])).toEqual({
      primary: { kind: 'fix', count: 2 }, secondary: { kind: 'send', count: 1 }, next: 'проверить ОКТРУ у 1 строки',
    })
    expect(headerPlan([failed(1), toSend(2), toCheck(3), toCheck(4), toCheck(5), toCheck(6), toCheck(7)]).next).toBe('проверить ОКТРУ у 5 строк')
  })
  it('нужно действие без готовых — исправить и проверить ОКТРУ, без «Дальше»', () => {
    expect(headerPlan([failed(1), toCheck(2), toCheck(3)])).toEqual({ primary: { kind: 'fix', count: 1 }, secondary: { kind: 'check', count: 2 }, next: '' })
  })
  it('только нужно действие — одна кнопка', () => {
    expect(headerPlan([failed(1), inNkt(2), withNtin(3)])).toEqual({ primary: { kind: 'fix', count: 1 }, secondary: null, next: '' })
  })
  it('проверить ОКТРУ — главная, отправка готовых — вторичная, дальше — отправить все неотправленные', () => {
    expect(headerPlan([toCheck(1), toCheck(2), toSend(3), inNkt(4), withNtin(5)])).toEqual({
      primary: { kind: 'check', count: 2 }, secondary: { kind: 'send', count: 1 }, next: 'отправить в НКТ все 3 строки',
    })
    expect(headerPlan([toCheck(1), toCheck(2), toCheck(3), toCheck(4), toCheck(5)])).toEqual({
      primary: { kind: 'check', count: 5 }, secondary: null, next: 'отправить в НКТ все 5 строк',
    })
  })
  it('только готовые — отправить', () => {
    expect(headerPlan([toSend(1), toSend(2), inNkt(3)])).toEqual({ primary: { kind: 'send', count: 2 }, secondary: null, next: '' })
  })
  it('всё в НКТ — кнопок нет', () => {
    expect(headerPlan([inNkt(1), withNtin(2)])).toEqual({ primary: null, secondary: null, next: '' })
  })
})

describe('batchProgress', () => {
  it('ход работы: строки, ОКТРУ, отправлено, NTIN, подбор', () => {
    expect(batchProgress({ rows: 10, confirmed: 8, sent: 5, completed: 3, pending: 2 })).toEqual({ rows: 10, oktru: 8, sent: 5, ntin: 3, pending: 2 })
  })
})

describe('batchAttention', () => {
  it('нужно действие и проверка ОКТРУ (без строк в подборе); готовые тогда не показываются', () => {
    expect(batchAttention({ rows: 10, confirmed: 6, sent: 2, attention: 2, pending: 1 })).toEqual([
      { tone: 'error', label: 'Нужно действие: 2' }, { tone: 'warn', label: 'Проверить ОКТРУ: 3' },
    ])
    expect(batchAttention({ rows: 4, confirmed: 4, sent: 1, attention: 1, pending: 0 })).toEqual([{ tone: 'error', label: 'Нужно действие: 1' }])
    expect(batchAttention({ rows: 4, confirmed: 2, sent: 0, attention: 0, pending: 0 })).toEqual([{ tone: 'warn', label: 'Проверить ОКТРУ: 2' }])
  })
  it('готовы к отправке — только когда больше ничего не требуется', () => {
    expect(batchAttention({ rows: 5, confirmed: 5, sent: 2, attention: 0, pending: 0 })).toEqual([{ tone: '', label: 'Готовы к отправке: 3' }])
  })
  it('всё в порядке — пусто', () => {
    expect(batchAttention({ rows: 5, confirmed: 5, sent: 5, attention: 0, pending: 0 })).toEqual([])
    expect(batchAttention({ rows: 3, confirmed: 0, sent: 0, attention: 0, pending: 3 })).toEqual([])
  })
})

describe('batchTab', () => {
  it('требует действия → готова → в работе, взаимоисключающие', () => {
    expect(batchTab({ rows: 3, completed: 3, attention: 1 })).toBe('action')
    expect(batchTab({ rows: 3, completed: 1, attention: 2 })).toBe('action')
    expect(batchTab({ rows: 3, completed: 3, attention: 0 })).toBe('done')
    expect(batchTab({ rows: 3, completed: 2, attention: 0 })).toBe('work')
    expect(batchTab({ rows: 0, completed: 0, attention: 0 })).toBe('work')
  })
})

describe('dateGroup', () => {
  // Даты задаются в локальном времени, в функцию идут ISO-строкой в UTC — как createdAt с сервера.
  const iso = (year: number, month: number, day: number, hour: number, minute: number) => new Date(year, month, day, hour, minute).toISOString()
  it('сегодня, вчера и ранее по локальной календарной дате', () => {
    const now = new Date(2026, 10, 18, 9, 30)
    expect(dateGroup(iso(2026, 10, 18, 0, 5), now)).toBe('Сегодня')
    expect(dateGroup(iso(2026, 10, 18, 23, 55), now)).toBe('Сегодня')
    expect(dateGroup(iso(2026, 10, 17, 23, 59), now)).toBe('Вчера')
    expect(dateGroup(iso(2026, 10, 17, 0, 0), now)).toBe('Вчера')
    expect(dateGroup(iso(2026, 10, 16, 23, 59), now)).toBe('Ранее')
    expect(dateGroup(iso(2025, 10, 18, 9, 30), now)).toBe('Ранее')
  })
  it('вчера через начало месяца и года', () => {
    expect(dateGroup(iso(2026, 10, 30, 22, 0), new Date(2026, 11, 1, 1, 0))).toBe('Вчера')
    expect(dateGroup(iso(2026, 1, 28, 12, 0), new Date(2026, 2, 1, 8, 0))).toBe('Вчера')
    expect(dateGroup(iso(2026, 11, 31, 23, 0), new Date(2027, 0, 1, 0, 30))).toBe('Вчера')
    expect(dateGroup(iso(2026, 11, 30, 23, 0), new Date(2027, 0, 1, 0, 30))).toBe('Ранее')
  })
})
