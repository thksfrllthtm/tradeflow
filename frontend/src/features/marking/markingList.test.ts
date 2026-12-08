import { describe, expect, it } from 'vitest'
import { MarkingFileSummary } from './markingApi'
import { currentStage, orderAttention, orderCounts, orderMatches, orderStages, orderStatus, stageText } from './markingList'

const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', client: 'ТОО Ромашка', sheet: 'Лист_1', rows: 10, ready: 10, ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, exportedAt: null, hasSource: true, createdByName: 'Alina',
  createdAt: '2026-11-28T10:00:00Z', ...extra,
})
// Все пять этапов пройдены.
const finished = (rows = 10) => item({ rows, ready: rows, checkedRows: rows, sent: rows, processing: rows, received: rows })

describe('orderStages и currentStage', () => {
  it('пять этапов «сделано/всего»: заполнено, проверено, отправлено, на обработке, получено', () => {
    expect(orderStages(item({ rows: 316, ready: 279, checkedRows: 6, sent: 0 }))).toEqual([
      { done: 279, total: 316 }, { done: 6, total: 316 }, { done: 0, total: 316 }, { done: 0, total: 316 }, { done: 0, total: 316 },
    ])
  })

  it('текущий — первый незавершённый; все пройдены — 5', () => {
    expect(currentStage(orderStages(item({ ready: 7 })))).toBe(0)
    expect(currentStage(orderStages(item({ checkedRows: 3 })))).toBe(1)
    expect(currentStage(orderStages(item({ checkedRows: 10, sent: 10 })))).toBe(3)
    expect(currentStage(orderStages(finished()))).toBe(5)
  })

  it('сделано больше строк (рассинхрон) — ограничено числом строк', () => {
    expect(orderStages(item({ rows: 5, ready: 7, checkedRows: 9 })).slice(0, 2)).toEqual([{ done: 5, total: 5 }, { done: 5, total: 5 }])
  })

  it('заказ без строк — ни один этап не пройден, текущий первый', () => {
    expect(currentStage(orderStages(item({ rows: 0, ready: 0 })))).toBe(0)
  })
})

describe('orderStatus', () => {
  it('есть строки с вопросами или замечания — «Нужно действие», даже если всё отправлено', () => {
    expect(orderStatus(item({ ready: 7 }))).toBe('action')
    expect(orderStatus(item({ remarks: 1, checkedRows: 10 }))).toBe('action')
    expect(orderStatus({ ...finished(), remarks: 2 })).toBe('action')
  })

  it('все пять этапов пройдены — «Маркировки получены»', () => {
    expect(orderStatus(finished())).toBe('done')
  })

  it('received без остальных этапов — не «получены», а «На модерации» (раз что-то отправлено)', () => {
    expect(orderStatus(item({ checkedRows: 10, sent: 4, received: 10 }))).toBe('moderation')
  })

  it('что-то отправлено — «На модерации»; иначе — «В работе»', () => {
    expect(orderStatus(item({ checkedRows: 10, sent: 1 }))).toBe('moderation')
    expect(orderStatus(item({ checkedRows: 10 }))).toBe('work')
    expect(orderStatus(item())).toBe('work')
  })

  it('пустой заказ (0 строк) — «В работе»', () => {
    expect(orderStatus(item({ rows: 0, ready: 0 }))).toBe('work')
  })
})

describe('stageText', () => {
  it('«Этап K из 5: что» для текущего; всё пройдено — «Все 5 этапов пройдены»', () => {
    expect(stageText(item({ ready: 3 }))).toBe('Этап 1 из 5: заполнение')
    expect(stageText(item())).toBe('Этап 2 из 5: проверка программой')
    expect(stageText(item({ checkedRows: 10 }))).toBe('Этап 3 из 5: отправка на модерацию')
    expect(stageText(item({ checkedRows: 10, sent: 10 }))).toBe('Этап 4 из 5: обработка системой')
    expect(stageText(item({ checkedRows: 10, sent: 10, processing: 10 }))).toBe('Этап 5 из 5: получение маркировок')
    expect(stageText(finished())).toBe('Все 5 этапов пройдены')
  })
})

describe('orderAttention', () => {
  it('«Ждут ответа» — строк (rows − ready), в подсказке — ячеек; «Замечаний»', () => {
    expect(orderAttention(item({ rows: 443, ready: 410, ask: 61, remarks: 2 }))).toEqual([
      { label: 'Ждут ответа: 33', tip: 'Ячеек без ответа: 61' },
      { label: 'Замечаний: 2' },
    ])
    expect(orderAttention(item({ remarks: 1 }))).toEqual([{ label: 'Замечаний: 1' }])
  })

  it('всё в порядке — пустой список', () => {
    expect(orderAttention(item())).toEqual([])
  })
})

describe('orderMatches', () => {
  it('по клиенту и по имени файла без учёта регистра и ё/е, с пробелами по краям', () => {
    const order = item({ name: 'Заказ Ёлка.XLSX', client: 'ИП Сёмин' })
    expect(orderMatches(order, 'ЗАКАЗ')).toBe(true)
    expect(orderMatches(order, 'елка')).toBe(true)
    expect(orderMatches(order, 'семин')).toBe(true)
    expect(orderMatches(item({ name: 'елка.xlsx' }), 'Ёлка')).toBe(true)
    expect(orderMatches(order, '  xlsx  ')).toBe(true)
    expect(orderMatches(order, 'сапоги')).toBe(false)
  })

  it('пустой запрос находит всё', () => {
    expect(orderMatches(item(), '')).toBe(true)
    expect(orderMatches(item(), '   ')).toBe(true)
  })
})

describe('orderCounts', () => {
  it('заказы по статусам и сумма строк, ждущих ответа', () => {
    expect(orderCounts([item({ rows: 316, ready: 279 }), item({ ready: 4 }), item({ remarks: 1 }), finished(), item({ sent: 2 }), item()]))
      .toEqual({ all: 6, action: 3, done: 1, moderation: 1, work: 1, waiting: 37 + 6 })
  })

  it('пустой список — нули', () => {
    expect(orderCounts([])).toEqual({ all: 0, action: 0, done: 0, moderation: 0, work: 0, waiting: 0 })
  })
})
