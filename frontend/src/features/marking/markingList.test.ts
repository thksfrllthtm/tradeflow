import { describe, expect, it } from 'vitest'
import { MarkingFileSummary } from './markingApi'
import { captionStage, currentStage, orderAttention, orderBadge, orderCounts, orderInScope, orderMatches, orderStages, orderStatus, processingNote, scopeCounts, stageAlerts, stageDetails, waitingRows } from './markingList'

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, waiting: Math.max(0, (extra.rows ?? 10) - (extra.ready ?? 10)), ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina',
  createdAt: '2026-11-28T10:00:00Z', aiSkipped: false, shipped: 0, shippedPart: 0, importer: 0, importerPart: 0, handed: 0, handedPart: 0, importerId: null, importerName: '', free: false, ...extra,
})
// Пройдены этапы 1–3 (маркировки получены), карго ничего не отправлено.
const finished = (rows = 10) => item({ rows, ready: rows, checkedRows: rows, sent: rows, processing: rows, received: rows })

describe('orderStages и currentStage', () => {
  it('шесть этапов «сделано/всего»: заполнено, отправлено, получено, отправлено карго, у импортёра, передано клиенту; «проверено» и «на обработке» не показываются', () => {
    expect(orderStages(item({ rows: 316, ready: 279, checkedRows: 6, sent: 6, processing: 3, received: 2, shipped: 1, shippedPart: 1 }))).toEqual([
      { done: 279, total: 316 }, { done: 6, total: 316 }, { done: 2, total: 316 }, { done: 1, total: 316 }, { done: 0, total: 316 }, { done: 0, total: 316 },
    ])
    // Этапы 5–6 — строки, все коды которых принял импортёр и передал клиенту; части в «сделано» не входят.
    expect(orderStages({ ...finished(), shipped: 8, importer: 5, handed: 3 }).slice(3))
      .toEqual([{ done: 8, total: 10 }, { done: 5, total: 10 }, { done: 3, total: 10 }])
    expect(currentStage(orderStages({ ...finished(), shipped: 10, importer: 10, handed: 4 }))).toBe(5)
    expect(currentStage(orderStages({ ...finished(), shipped: 10, importer: 10, handed: 10 }))).toBe(6)
  })

  it('заказ сотрудника (не отправлялся): строки со статусом третьего этапа считаются прошедшими этап 2', () => {
    expect(orderStages(item({ processing: 3, received: 5, rejected: 1 }))[1]).toEqual({ done: 9, total: 10 })
    expect(orderStatus(item({ received: 10 }))).toBe('done')
  })

  it('текущий — первый незавершённый; этапы 1–3 пройдены — 3 (отправка карго)', () => {
    expect(currentStage(orderStages(item({ ready: 7 })))).toBe(0)
    expect(currentStage(orderStages(item({ checkedRows: 3 })))).toBe(1)
    expect(currentStage(orderStages(item({ sent: 10, processing: 10 })))).toBe(2)
    expect(currentStage(orderStages(finished()))).toBe(3)
  })

  it('сделано больше строк (рассинхрон) — ограничено числом строк', () => {
    expect(orderStages(item({ rows: 5, ready: 7, sent: 9 })).slice(0, 2)).toEqual([{ done: 5, total: 5 }, { done: 5, total: 5 }])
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

  it('этапы 1–3 пройдены — «Маркировки получены»; «проверено», «на обработке» и этапы 4–6 на это не влияют', () => {
    expect(orderStatus(finished())).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 0 })).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 10 })).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 3 })).toBe('done')
    expect(orderStatus(item({ sent: 10, received: 10 }))).toBe('done')
  })

  it('этап 3 — из received: все строки получили коды — «Маркировки получены», часть — «На модерации»', () => {
    const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
    expect(orderStages(item({ ...sent, received: 4 }))[2]).toEqual({ done: 4, total: 10 })
    expect(orderStatus(item({ ...sent, received: 4, processing: 6 }))).toBe('moderation')
    expect(orderStatus(item({ ...sent, received: 10 }))).toBe('done')
  })

  it('есть отклонённые строки — «Нужно действие», «Маркировки получены» не бывает, даже если остальные получили коды', () => {
    const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
    expect(orderStatus(item({ ...sent, received: 9, rejected: 1 }))).toBe('action')
    expect(orderStatus(item({ ...sent, received: 10, rejected: 1 }))).toBe('action')
    expect(orderBadge(item({ ...sent, received: 9, rejected: 1 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
    expect(orderCounts([item({ ...sent, rejected: 2 })])).toMatchObject({ action: 1, done: 0, moderation: 0 })
  })

  it('received без заполненного этапа 1 — не «получены»; этап 2 полученные строки прошли сами', () => {
    expect(orderStatus(item({ ready: 4, waiting: 0, sent: 4, received: 10 }))).toBe('moderation')
    expect(orderStatus(item({ checkedRows: 10, sent: 4, received: 10 }))).toBe('done')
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
  it('неотправленный с вопросами и замечаниями — одна строка через « · » на этапе 1', () => {
    expect(stageAlerts(item({ rows: 10, ready: 7, remarks: 2 }))).toEqual(['ждут ответа: 3 · замечаний: 2', '', '', '', '', ''])
  })

  it('неотправленный: только вопросы или только замечания — этап 1', () => {
    expect(stageAlerts(item({ rows: 10, ready: 7 }))).toEqual(['ждут ответа: 3', '', '', '', '', ''])
    expect(stageAlerts(item({ checkedRows: 10, remarks: 2 }))).toEqual(['замечаний: 2', '', '', '', '', ''])
  })

  it('возвращённый и не отправленный снова — этап 2', () => {
    expect(stageAlerts(item({ checkedRows: 10, returnedAt: '2026-12-08T10:00:00Z' }))).toEqual(['', 'возвращён', '', '', '', ''])
  })

  it('отправленный с вопросами — только этап 3', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, ask: 25 }))).toEqual(['', '', 'ждут ответа: 5', '', '', ''])
  })

  it('отправленный с вопросами и замечаниями — одна строка через « · » на этапе 3', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, remarks: 2 })))
      .toEqual(['', '', 'ждут ответа: 5 · замечаний: 2', '', '', ''])
  })

  it('отправленный без вопросов и замечаний — ничего', () => {
    expect(stageAlerts(item({ rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0, returnedAt: '2026-12-08T10:00:00Z' })))
      .toEqual(['', '', '', '', '', ''])
  })
})

describe('captionStage', () => {
  const stages = (...done: number[]) => done.map((value) => ({ done: value, total: 10 }))

  it('у этапа есть подпись — он, а не текущий', () => {
    expect(captionStage(stages(10, 0, 0), ['', 'возвращён', ''])).toBe(1)
    expect(captionStage(stages(10, 10, 0), ['', '', 'ждут ответа: 5'])).toBe(2)
    expect(captionStage(stages(7, 0, 0), ['ждут ответа: 3', '', ''])).toBe(0)
  })

  it('подписей нет — текущий этап', () => {
    expect(captionStage(stages(7, 0, 0), ['', '', ''])).toBe(0)
    expect(captionStage(stages(10, 0, 0), ['', '', ''])).toBe(1)
    expect(captionStage(stages(10, 10, 3), ['', '', ''])).toBe(2)
  })

  it('подписи у двух этапов — первый из них', () => {
    expect(captionStage(stages(10, 0, 0), ['', 'возвращён', 'ждут ответа: 1'])).toBe(1)
    expect(captionStage(stages(7, 0, 0), ['замечаний: 2', 'возвращён', ''])).toBe(0)
  })

  it('все этапы пройдены — последний (2), а не 3', () => {
    expect(captionStage(stages(10, 10, 10), ['', '', ''])).toBe(2)
  })
})

describe('processingNote', () => {
  it('«на обработке: N» при processing > 0; иначе пусто', () => {
    expect(processingNote(item({ sent: 10, processing: 3 }))).toBe('на обработке: 3')
    expect(processingNote(item({ sent: 10 }))).toBe('')
  })
})

describe('stageDetails', () => {
  it('«Название: сделано из всего строк» по шести этапам; у неотправленного вопросы и замечания — на этапе 1', () => {
    expect(stageDetails(item({ rows: 5, ready: 3, remarks: 2 }))).toEqual([
      'Заполнено: 3 из 5 строк · ждут ответа: 2 · замечаний: 2', 'На модерации: 0 из 5 строк', 'Маркировки получены: 0 из 5 строк',
      'Отправлено карго: 0 из 5 строк', 'Получено импортёром: 0 из 5 строк', 'Передано клиенту: 0 из 5 строк',
    ])
  })

  it('одна строка — «из 1 строки»; возвращённый — «возвращён на доработку» на этапе 2', () => {
    expect(stageDetails(item({ rows: 1, ready: 1, checkedRows: 1, returnedAt: '2026-12-08T10:00:00Z' })).slice(0, 2))
      .toEqual(['Заполнено: 1 из 1 строки', 'На модерации: 0 из 1 строки · возвращён на доработку'])
  })

  it('этап 3 — «на обработке» и «отклонено», этап 4 — «частично: N»; нулевые подробности не пишутся', () => {
    const sent = { rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0 }
    expect(stageDetails(item({ ...sent, processing: 2, received: 2, rejected: 1, shipped: 1, shippedPart: 1 })).slice(2, 4))
      .toEqual(['Маркировки получены: 2 из 5 строк · на обработке: 2 · отклонено: 1', 'Отправлено карго: 1 из 5 строк · частично: 1'])
    expect(stageDetails(item({ ...sent, received: 5, shipped: 5 })).slice(2, 4))
      .toEqual(['Маркировки получены: 5 из 5 строк', 'Отправлено карго: 5 из 5 строк'])
  })

  it('этапы 5–6 — «частично: N» по importerPart и handedPart; нулевые части не пишутся', () => {
    const sent = { rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0, received: 5, shipped: 5 }
    expect(stageDetails(item({ ...sent, importer: 3, importerPart: 1, handed: 1, handedPart: 2 })).slice(4))
      .toEqual(['Получено импортёром: 3 из 5 строк · частично: 1', 'Передано клиенту: 1 из 5 строк · частично: 2'])
    expect(stageDetails(item({ ...sent, importer: 5, handed: 5 })).slice(4))
      .toEqual(['Получено импортёром: 5 из 5 строк', 'Передано клиенту: 5 из 5 строк'])
  })
})

describe('orderAttention', () => {
  it('«Отклонено: N» при rejected > 0 — с подсказкой, после «Замечаний»', () => {
    expect(orderAttention(item({ sent: 10, rejected: 2, remarks: 1 }))).toEqual([
      { label: 'Замечаний: 1' },
      { label: 'Отклонено: 2', tip: 'Строк отклонено: 2' },
    ])
    expect(orderAttention(item({ sent: 10, rejected: 0 }))).toEqual([])
  })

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

  it('«ИИ не проверял» при aiSkipped — с подсказкой, после «Ждут ответа» и «Замечаний»; без aiSkipped — нет', () => {
    const skipped = { label: 'ИИ не проверял', tip: 'ИИ был недоступен: заказ проверила только программа' }
    expect(orderAttention(item({ aiSkipped: true }))).toEqual([skipped])
    expect(orderAttention(item({ rows: 443, ready: 410, ask: 61, remarks: 2, aiSkipped: true }))).toEqual([
      { label: 'Ждут ответа: 33', tip: 'Ячеек без ответа: 61' },
      { label: 'Замечаний: 2' },
      skipped,
    ])
    expect(orderAttention(item({ remarks: 1, aiSkipped: false }))).toEqual([{ label: 'Замечаний: 1' }])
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

describe('orderInScope и scopeCounts', () => {
  // Импортер 8: свой заказ, принятый им заказ клиента, свободный, взятый другим импортером, свой заказ другого импортера.
  const orders = [
    item({ id: 1, createdBy: 8, importerId: 8 }),
    item({ id: 2, createdBy: 3, importerId: 8 }),
    item({ id: 3, createdBy: 3, free: true }),
    item({ id: 4, createdBy: 3, importerId: 9 }),
    item({ id: 5, createdBy: 9, importerId: 9 }),
  ]
  const ids = (scope: 'mine' | 'free' | 'all') => orders.filter((order) => orderInScope(order, scope, 8)).map((order) => order.id)

  it('«Мои» — создал или ведёт; «Свободные» — free; «Все» — всё', () => {
    expect(ids('mine')).toEqual([1, 2])
    expect(ids('free')).toEqual([3])
    expect(ids('all')).toEqual([1, 2, 3, 4, 5])
    // Создал сам, хотя importerId не пришёл (старый сервер), — тоже «Мои».
    expect(orderInScope(item({ createdBy: 8 }), 'mine', 8)).toBe(true)
  })

  it('счётчики списков', () => {
    expect(scopeCounts(orders, 8)).toEqual({ mine: 2, free: 1, all: 5 })
    expect(scopeCounts([], 8)).toEqual({ mine: 0, free: 0, all: 0 })
  })
})
