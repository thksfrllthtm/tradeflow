import { describe, expect, it } from 'vitest'
import { MarkingFileSummary } from './markingApi'
import { currentStage, orderAttention, orderBadge, orderCounts, orderMatches, orderStages, orderStatus, stageAlerts, waitingRows } from './markingList'

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, waiting: Math.max(0, (extra.rows ?? 10) - (extra.ready ?? 10)), ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina',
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

  it('возвращён на доработку и не отправлен снова — вкладка «Нужно действие»; отправлен снова — как обычно', () => {
    const returnedAt = '2026-12-08T10:00:00Z'
    expect(orderStatus(item({ checkedRows: 10, returnedAt }))).toBe('action')
    expect(orderStatus(item({ checkedRows: 10, sent: 10, returnedAt }))).toBe('moderation')
  })
})

describe('orderBadge', () => {
  const returnedAt = '2026-12-08T10:00:00Z'
  it('возвращённый — «Возвращён на доработку» (тон как у «Нужно действие») вместо «Нужно действие» и «В работе»', () => {
    expect(orderBadge(item({ checkedRows: 10, returnedAt }))).toEqual({ tone: 'warn', label: 'Возвращён на доработку' })
    expect(orderBadge(item({ ready: 7, returnedAt }))).toEqual({ tone: 'warn', label: 'Возвращён на доработку' })
  })
  it('остальные — плашка статуса как раньше; отправленный снова возвращённым не считается', () => {
    expect(orderBadge(item({ ready: 7 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
    expect(orderBadge(item())).toEqual({ tone: 'info', label: 'В работе' })
    expect(orderBadge(item({ checkedRows: 10, sent: 10, returnedAt }))).toEqual({ tone: 'info', label: 'На модерации' })
    expect(orderBadge(finished())).toEqual({ tone: 'ok', label: 'Маркировки получены' })
  })
})

describe('waitingRows', () => {
  it('строк с вопросами — из waiting, а не rows − ready (у отправленного ready = rows)', () => {
    expect(waitingRows(item({ rows: 5, ready: 5, sent: 5, waiting: 3 }))).toBe(3)
    expect(waitingRows(item({ rows: 5, ready: 2, waiting: 0 }))).toBe(0)
  })
})

describe('stageAlerts', () => {
  it('неотправленный: вопросы — этап 1, замечания — этап 2', () => {
    expect(stageAlerts(item({ rows: 10, ready: 7, remarks: 2 }))).toEqual(['ждут ответа: 3', 'замечаний: 2', '', '', ''])
  })

  it('возвращённый и не отправленный снова — этап 3', () => {
    expect(stageAlerts(item({ checkedRows: 10, returnedAt: '2026-12-08T10:00:00Z' }))).toEqual(['', '', 'возвращён', '', ''])
  })

  it('отправленный с вопросами — только этап 4', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, ask: 25 }))).toEqual(['', '', '', 'ждут ответа: 5', ''])
  })

  it('отправленный с вопросами и замечаниями — одна строка через « · » на этапе 4', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, remarks: 2 })))
      .toEqual(['', '', '', 'ждут ответа: 5 · замечаний: 2', ''])
  })

  it('отправленный без вопросов и замечаний — ничего', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0, returnedAt: '2026-12-08T10:00:00Z' })))
      .toEqual(['', '', '', '', ''])
  })
})

describe('orderAttention', () => {
  it('«Ждут ответа» — строк (waiting), в подсказке — ячеек; «Замечаний»', () => {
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
  it('по клиенту (создателю) и по имени файла без учёта регистра и ё/е, с пробелами по краям', () => {
    const order = item({ name: 'Заказ Ёлка.XLSX', createdByName: 'Сёмин' })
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

  it('возвращённый на доработку — в «нужно действие»', () => {
    expect(orderCounts([item({ checkedRows: 10, returnedAt: '2026-12-08T10:00:00Z' }), item()]))
      .toEqual({ all: 2, action: 1, done: 0, moderation: 0, work: 1, waiting: 0 })
  })

  it('пустой список — нули', () => {
    expect(orderCounts([])).toEqual({ all: 0, action: 0, done: 0, moderation: 0, work: 0, waiting: 0 })
  })
})
