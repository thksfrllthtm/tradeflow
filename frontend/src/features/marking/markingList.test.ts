import { describe, expect, it } from 'vitest'
import { CargoStockRow } from './importerShipmentsApi'
import { MarkingFileSummary, MarkingRow } from './markingApi'
import { CARGO_STAGE_TITLES, cargoAction, cargoMatches, cargoOrders, cargoStageDetails, cargoStages, cargoState, inCargoTab, inOrderTab, marksReady, orderAttention, orderBadge, orderCounts, orderInScope, orderMatches, orderNotes, orderStages, orderStatus, orderSteps, pageOrder, scopeCounts, stageDetails, stepStages, waitingRows } from './markingList'
import { Shipment, ShipmentItem } from './shipmentsApi'
import { Role } from '@/shared/types/user'

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, waiting: Math.max(0, (extra.rows ?? 10) - (extra.ready ?? 10)), ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina', clientId: 3, clientName: 'Alina',
  createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z', aiSkipped: false, shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, importerId: null, importerName: '', free: false, marksOpened: false, clientWaiting: 0, clientNoLogin: false, ...extra,
})
// Все строки созданы, модерированы и получили коды (маркировки получены), карго ничего не отправлено.
const finished = (rows = 10) => item({ rows, ready: rows, checkedRows: rows, sent: rows, processing: rows, received: rows })

describe('orderStages', () => {
  it('десять этапов «сделано/всего строк»: создано, модерировано, коды создаются, получены, нанесены (applied), отправлено логистике, принято логистикой, у импортёра, введено в оборот, у клиента', () => {
    expect(orderStages(item({ rows: 316, ready: 279, checkedRows: 6, sent: 6, processing: 3, received: 2, rejected: 1, applied: 2, shipped: 1, shippedPart: 1, accepted: 1 }))).toEqual([
      { done: 279, total: 316 }, { done: 6, total: 316 }, { done: 5, total: 316 }, { done: 2, total: 316 },
      { done: 2, total: 316 }, { done: 1, total: 316 }, { done: 1, total: 316 }, { done: 0, total: 316 }, { done: 0, total: 316 }, { done: 0, total: 316 },
    ])
    // Этапы 6–10 — строки, все коды которых дошли; части в «сделано» не входят.
    expect(orderStages({ ...finished(), shipped: 8, accepted: 6, importer: 5, circulated: 4, handed: 3 }).slice(5))
      .toEqual([{ done: 8, total: 10 }, { done: 6, total: 10 }, { done: 5, total: 10 }, { done: 4, total: 10 }, { done: 3, total: 10 }])
  })

  it('«Коды создаются» — накопительно: на обработке и уже с кодами', () => {
    expect(orderStages(item({ sent: 10, processing: 4, received: 3 }))[2]).toEqual({ done: 7, total: 10 })
    expect(orderStages(item({ sent: 10, received: 10 }))[2]).toEqual({ done: 10, total: 10 })
  })

  it('заказ сотрудника (не отправлялся): строки на обработке, с кодами и отклонённые — модерированы', () => {
    expect(orderStages(item({ processing: 3, received: 5, rejected: 1 }))[1]).toEqual({ done: 9, total: 10 })
    expect(orderStatus(item({ received: 10 }))).toBe('done')
  })

  it('сделано больше строк (рассинхрон) — ограничено числом строк', () => {
    expect(orderStages(item({ rows: 5, ready: 7, processing: 9 })).slice(0, 3)).toEqual([{ done: 5, total: 5 }, { done: 5, total: 5 }, { done: 5, total: 5 }])
  })
})

describe('файл обрабатывается (parsing)', () => {
  it('«Обрабатывается», без шагов, внимания и ответов; только во вкладке «Все»; этапы — как есть', () => {
    const order = item({ parsing: true, ready: 4, ask: 9 })
    const viewer = { id: order.createdBy ?? 0, role: 'admin' as const }
    expect(orderBadge(order)).toEqual({ tone: 'info', label: 'Обрабатывается' })
    expect([orderSteps(order, viewer), orderNotes(order, viewer)]).toEqual([[], []])
    expect(orderCounts([order], viewer)).toEqual({ all: 1, action: 0, done: 0, moderation: 0, waiting: 0 })
    expect(orderStages(order)[0]).toEqual({ done: 4, total: 10 })
  })
})

describe('этапы и статус логистики (cargo)', () => {
  it('четыре этапа «сделано/всего строк»: принято логистикой, у импортёра, введено в оборот, у клиента; части в «сделано» не входят', () => {
    expect(CARGO_STAGE_TITLES).toEqual(['Принято', 'У импортёра', 'Введено в оборот', 'У клиента'])
    expect(cargoStages(item({ rows: 6, accepted: 5, cargoWaiting: 1, importer: 3, importerPart: 1, circulated: 2, circulatedPart: 2, handed: 1, handedPart: 1 })))
      .toEqual([{ done: 5, total: 6 }, { done: 3, total: 6 }, { done: 2, total: 6 }, { done: 1, total: 6 }])
    // Этапы клиента логистике не нужны: модерация, нанесение и отправка на её этапы не влияют.
    expect(cargoStages(item({ rows: 4, ready: 4, checkedRows: 4, sent: 4, received: 4, applied: 4, shipped: 4 })))
      .toEqual([{ done: 0, total: 4 }, { done: 0, total: 4 }, { done: 0, total: 4 }, { done: 0, total: 4 }])
  })

  it('сделано больше строк (рассинхрон) или меньше нуля — в пределах 0…строк', () => {
    expect(cargoStages(item({ rows: 3, accepted: 5, importer: -1, circulated: 3, handed: 9 })))
      .toEqual([{ done: 3, total: 3 }, { done: 0, total: 3 }, { done: 3, total: 3 }, { done: 3, total: 3 }])
  })

  it('подсказки: «Этап: N из M строк», у дошедших частично — «частично: K»; и у «Принято»', () => {
    expect(cargoStageDetails(item({ rows: 5, accepted: 4, acceptedPart: 1, importer: 2, importerPart: 1, circulated: 1, circulatedPart: 0, handed: 0, handedPart: 2 }))).toEqual([
      'Принято: 4 из 5 строк · частично: 1', 'У импортёра: 2 из 5 строк · частично: 1', 'Введено в оборот: 1 из 5 строк', 'У клиента: 0 из 5 строк · частично: 2',
    ])
    expect(cargoStageDetails(item({ rows: 1, accepted: 1 }))[0]).toBe('Принято: 1 из 1 строки')
  })
})

describe('orderStatus', () => {
  it('есть строки с вопросами или замечания — «Нужно действие», даже если всё отправлено', () => {
    expect(orderStatus(item({ ready: 7 }))).toBe('action')
    expect(orderStatus(item({ remarks: 1, checkedRows: 10 }))).toBe('action')
    expect(orderStatus({ ...finished(), remarks: 2 })).toBe('action')
  })

  it('все строки созданы, модерированы и получили коды — «Маркировки получены»; «проверено», «Коды создаются» и «Коды нанесены» и этапы 6–10 на это не влияют', () => {
    expect(orderStatus(finished())).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 0 })).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 10 })).toBe('done')
    expect(orderStatus({ ...finished(), shipped: 3 })).toBe('done')
    expect(orderStatus({ ...finished(), applied: 4 })).toBe('done')
    expect(orderStatus(item({ sent: 10, received: 10 }))).toBe('done')
  })

  it('«Коды получены» — из received: все строки получили коды — «Маркировки получены», часть — «На модерации»', () => {
    const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
    expect(orderStages(item({ ...sent, received: 4 }))[3]).toEqual({ done: 4, total: 10 })
    expect(orderStatus(item({ ...sent, received: 4, processing: 6 }))).toBe('moderation')
    expect(orderStatus(item({ ...sent, received: 10 }))).toBe('done')
  })

  it('есть отклонённые строки — «Нужно действие», «Маркировки получены» не бывает, даже если остальные получили коды', () => {
    const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
    expect(orderStatus(item({ ...sent, received: 9, rejected: 1 }))).toBe('action')
    expect(orderStatus(item({ ...sent, received: 10, rejected: 1 }))).toBe('action')
    expect(orderBadge(item({ ...sent, received: 9, rejected: 1 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
    expect(orderCounts([item({ ...sent, rejected: 2 })], { id: 7, role: 'admin' })).toMatchObject({ action: 1, done: 0, moderation: 0 })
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
  it('черновик (не отправлен и не возвращён) — серая «Черновик» даже с вопросами и замечаниями; вкладка — по orderStatus, как раньше', () => {
    expect(orderBadge(item())).toEqual({ tone: '', label: 'Черновик' })
    expect(orderBadge(item({ ready: 7 }))).toEqual({ tone: '', label: 'Черновик' })
    expect(orderBadge(item({ remarks: 2 }))).toEqual({ tone: '', label: 'Черновик' })
    expect(orderStatus(item())).toBe('work')
    expect(orderStatus(item({ ready: 7 }))).toBe('action')
    expect(orderStatus(item({ remarks: 2 }))).toBe('action')
  })
  it('не отправлен, но у всех строк маркировка или отказ — не черновик; хоть одна строка не решена или одни отказы — «Черновик»', () => {
    expect(orderBadge(item({ received: 10 }))).toEqual({ tone: 'ok', label: 'Маркировки получены' })
    expect(orderBadge(item({ received: 9, rejected: 1 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
    expect(orderBadge(item({ received: 9, processing: 1 }))).toEqual({ tone: '', label: 'Черновик' })
    expect(orderBadge(item({ rejected: 10 }))).toEqual({ tone: '', label: 'Черновик' })
  })
  it('отправленные — плашка статуса как раньше; отправленный снова возвращённым не считается', () => {
    expect(orderBadge(item({ checkedRows: 3, sent: 3, waiting: 2 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
    expect(orderBadge(item({ checkedRows: 10, sent: 10 }))).toEqual({ tone: 'info', label: 'На модерации' })
    expect(orderBadge(item({ checkedRows: 10, sent: 10, returnedAt }))).toEqual({ tone: 'info', label: 'На модерации' })
    expect(orderBadge(finished())).toEqual({ tone: 'ok', label: 'Маркировки получены' })
  })
})

describe('marksReady — пора ли маркировкам быть открытыми клиенту', () => {
  const rows = (...stages: MarkingRow['stage'][]): MarkingRow[] => stages.map((stage, index) => ({ sourceRow: index + 2, cells: {}, stage }))
  const own = { clientOrder: false, sent: false, clientId: 3, returnedAt: null }, returnedAt = '2026-12-08T10:00:00Z'
  const got = rows('received', 'rejected')

  it.each<[string, Parameters<typeof marksReady>[0], MarkingRow[], boolean]>([
    ['заказ сотрудника, не отправлен', own, got, true],
    ['есть строка без решения', own, rows('received', undefined), false],
    ['есть строка «на обработке»', own, rows('received', 'processing'), false],
    ['одни отказы', own, rows('rejected', 'rejected'), false],
    ['строк нет', own, [], false],
    ['клиента нет', { ...own, clientId: null }, got, false],
    ['заказ сотрудника на доработке', { ...own, returnedAt }, got, false],
    ['он же, отправлен снова', { ...own, returnedAt, sent: true }, got, true],
    ['заказ клиента, не отправлен', { ...own, clientOrder: true }, got, false],
    ['заказ клиента, отправлен', { ...own, clientOrder: true, sent: true }, got, true],
  ])('%s', (_, file, table, expected) => {
    expect(marksReady(file, table)).toBe(expected)
  })
})

describe('pageOrder', () => {
  const returnedAt = '2026-12-08T10:00:00Z'
  // Строка таблицы страницы: ask — есть ячейка с вопросом.
  const row = (sourceRow: number, ask = false, stage?: MarkingRow['stage']): MarkingRow => ({
    sourceRow, stage, cells: { brand: { source: 'Nike', value: 'Nike', status: 'ok' }, gender: { source: '', value: '', status: ask ? 'ask' : 'ok' } },
  })
  const zero = { applied: 0, shipped: 0, accepted: 0, importer: 0, circulated: 0, handed: 0 }

  it('черновик с вопросами: waiting — строк с вопросом, ready — без; не отправлен — sent 0', () => {
    expect(pageOrder([row(2, true), row(3, true), row(4), row(5)], false, null, 1)).toEqual({
      rows: 4, ready: 2, waiting: 2, sent: 0, processing: 0, received: 0, rejected: 0, returnedAt: null, remarks: 1, ...zero,
    })
  })

  it('отправленный с вопросом: ready — только строки без вопроса', () => {
    expect(pageOrder([row(2, true), row(3)], true, null, 0)).toMatchObject({ rows: 2, ready: 1, waiting: 1, sent: 2 })
  })

  it('отправленный: ready и sent — все строки, этапы — по статусам строк', () => {
    expect(pageOrder([row(2, false, 'processing'), row(3, false, 'received'), row(4, false, 'received'), row(5, false, 'rejected'), row(6)], true, null, 0)).toEqual({
      rows: 5, ready: 5, waiting: 0, sent: 5, processing: 1, received: 2, rejected: 1, returnedAt: null, remarks: 0, ...zero,
    })
  })

  it('плашка через orderBadge: получены у всех — «Маркировки получены», часть на обработке — «На модерации», с отклонённой — «Нужно действие»', () => {
    expect(orderBadge(pageOrder([row(2, false, 'received'), row(3, false, 'received')], true, null, 0))).toEqual({ tone: 'ok', label: 'Маркировки получены' })
    expect(orderBadge(pageOrder([row(2, false, 'processing'), row(3)], true, null, 0))).toEqual({ tone: 'info', label: 'На модерации' })
    expect(orderBadge(pageOrder([row(2, false, 'received'), row(3, false, 'rejected')], true, null, 0))).toEqual({ tone: 'warn', label: 'Нужно действие' })
  })

  it('не отправлен: без возврата — «Черновик», с returnedAt — «Возвращён на доработку»', () => {
    expect(orderBadge(pageOrder([row(2, true), row(3)], false, null, 0))).toEqual({ tone: '', label: 'Черновик' })
    expect(orderBadge(pageOrder([row(2), row(3)], false, returnedAt, 0))).toEqual({ tone: 'warn', label: 'Возвращён на доработку' })
  })
})

describe('waitingRows', () => {
  it('строк с вопросами — из waiting, а не rows − ready (у отправленного ready = rows)', () => {
    expect(waitingRows(item({ rows: 5, ready: 5, sent: 5, waiting: 3 }))).toBe(3)
    expect(waitingRows(item({ rows: 5, ready: 2, waiting: 0 }))).toBe(0)
  })
})

describe('stageDetails', () => {
  it('«Название: сделано из всего строк» по десяти этапам; вопросы и замечания не пишутся', () => {
    expect(stageDetails(item({ rows: 5, ready: 3, remarks: 2 }))).toEqual([
      'Создано заявок: 3 из 5 строк', 'Модерировано: 0 из 5 строк', 'Коды создаются: 0 из 5 строк', 'Коды получены: 0 из 5 строк', 'Коды нанесены: 0 из 5 строк',
      'Отправлено логистике: 0 из 5 строк', 'Принято логистикой: 0 из 5 строк', 'У импортёра: 0 из 5 строк', 'Введено в оборот: 0 из 5 строк', 'У клиента: 0 из 5 строк',
    ])
  })

  it('одна строка — «из 1 строки»; возвращённый — «возвращён на доработку» у «Модерировано»', () => {
    expect(stageDetails(item({ rows: 1, ready: 1, checkedRows: 1, returnedAt: '2026-12-08T10:00:00Z' })).slice(0, 2))
      .toEqual(['Создано заявок: 1 из 1 строки', 'Модерировано: 0 из 1 строки · возвращён на доработку'])
  })

  it('«Коды получены» — «отклонено: N», этапы 6–10 — «частично: N»; нулевые подробности не пишутся', () => {
    const sent = { rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0 }
    expect(stageDetails(item({ ...sent, processing: 2, received: 2, rejected: 1, shipped: 1, shippedPart: 1, acceptedPart: 1, importerPart: 1, circulatedPart: 2, handedPart: 3 })).slice(2))
      .toEqual(['Коды создаются: 4 из 5 строк', 'Коды получены: 2 из 5 строк · отклонено: 1', 'Коды нанесены: 0 из 5 строк', 'Отправлено логистике: 1 из 5 строк · частично: 1', 'Принято логистикой: 0 из 5 строк · частично: 1',
        'У импортёра: 0 из 5 строк · частично: 1', 'Введено в оборот: 0 из 5 строк · частично: 2', 'У клиента: 0 из 5 строк · частично: 3'])
    expect(stageDetails(item({ ...sent, received: 5, applied: 5, shipped: 5, accepted: 5, importer: 5, circulated: 5, handed: 5 })).slice(3))
      .toEqual(['Коды получены: 5 из 5 строк', 'Коды нанесены: 5 из 5 строк', 'Отправлено логистике: 5 из 5 строк', 'Принято логистикой: 5 из 5 строк', 'У импортёра: 5 из 5 строк', 'Введено в оборот: 5 из 5 строк', 'У клиента: 5 из 5 строк'])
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
      { label: 'Ждут ответа: 33', tip: 'Ячеек без ответа: 61', stage: 0 },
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
      { label: 'Ждут ответа: 33', tip: 'Ячеек без ответа: 61', stage: 0 },
      { label: 'Замечаний: 2' },
      skipped,
    ])
    expect(orderAttention(item({ remarks: 1, aiSkipped: false }))).toEqual([{ label: 'Замечаний: 1' }])
  })
})

describe('чужой заказ клиента (создал сотрудник)', () => {
  const returnedAt = '2026-12-08T10:00:00Z'

  it('«Нужно действие» не бывает: вопросы, замечания, возврат и отклонённые строки не в счёт', () => {
    for (const extra of [{ ready: 7 }, { remarks: 2 }, { returnedAt }, { rejected: 3 }, { rejected: 10 }]) {
      expect(orderStatus(item(extra))).toBe('action')
      expect(orderStatus(item(extra), true)).toBe('work')
    }
    expect(orderStatus(item({ sent: 10, remarks: 1, received: 4, rejected: 1 }), true)).toBe('moderation')
  })

  it('у всех строк маркировка получена или отклонена, хоть одна получена — «Маркировки получены»', () => {
    expect(orderStatus(item({ ready: 7, received: 9, rejected: 1 }), true)).toBe('done')
    expect(orderStatus(item({ sent: 10, received: 10 }), true)).toBe('done')
    expect(orderStatus(item({ sent: 10, received: 8, rejected: 1 }), true)).toBe('moderation')
    expect(orderStatus(item({ rows: 0, ready: 0 }), true)).toBe('work')
  })

  it('«Внимание» — только «Отклонено»; в подсказке этапа нет возврата', () => {
    expect(orderAttention(item({ ready: 7, ask: 5, remarks: 2, rejected: 1, aiSkipped: true }), true)).toEqual([{ label: 'Отклонено: 1', tip: 'Строк отклонено: 1' }])
    expect(stageDetails(item({ returnedAt }))[1]).toContain('возвращён на доработку')
    expect(stageDetails(item({ returnedAt }), true)[1]).toBe('Модерировано: 0 из 10 строк')
  })

  it('сводка вперемешку: чужие — без «ждут ответа», а «Нужно действие» — только своё', () => {
    const items = [item({ ready: 7 }), item({ ready: 4, createdBy: 8 }), item({ received: 9, rejected: 1, createdBy: 8 })]
    expect(orderCounts(items, { id: 7, role: 'client' }, (order) => order.createdBy !== 7)).toEqual({ all: 3, action: 1, done: 1, moderation: 0, waiting: 3 })
  })
})

describe('orderSteps — чей сейчас ход', () => {
  const labels = (extra: Partial<MarkingFileSummary>, role: Role, id = 7) => orderSteps(item(extra), { id, role }).map((step) => step.label)
  const sent = { rows: 10, ready: 10, sent: 10 }
  const done = { ...sent, received: 10 }
  const returned = { returnedAt: '2026-12-08T10:00:00Z' }
  const RETURNED = 'Исправьте и отправьте снова'
  // Автор заказа — 7, ведёт импортёр — 8, посторонний — 9.
  const led = { importerId: 8 }

  it.each<[string, Partial<MarkingFileSummary>, Role, number, string[]]>([
    // Вопросы и замечания — тому, кто может править.
    ['клиент, свой неотправленный', { ready: 7, remarks: 2 }, 'client', 7, ['Ждут ответа: 3', 'Замечаний: 2']],
    ['поставщик, свой неотправленный', { ready: 7 }, 'supplier', 7, ['Ждут ответа: 3']],
    ['клиент, свой отправленный', { ...sent, waiting: 3, remarks: 2 }, 'client', 7, []],
    ['клиент, заказ сотрудника', { ready: 7, remarks: 2 }, 'client', 3, []],
    ['администратор, любой', { ...sent, waiting: 3, ...led }, 'admin', 9, ['Ждут ответа: 3']],
    ['модератор, свой', { ready: 7 }, 'moderator', 7, ['Ждут ответа: 3']],
    ['импортёр, свой', { ready: 7, importerId: 7 }, 'importer', 7, ['Ждут ответа: 3']],
    ['импортёр, взятый и отправленный', { ...sent, remarks: 1, ...led }, 'importer', 8, ['Замечаний: 1']],
    ['импортёр, взятый, но на доработке', { ready: 7, ...led }, 'importer', 8, []],
    ['импортёр, свободный', { ...sent, waiting: 3, free: true }, 'importer', 8, []],
    ['импортёр, чужой', { ...sent, waiting: 3, ...led }, 'importer', 9, []],
    ['логист', { ...sent, waiting: 3, rejected: 1 }, 'cargo', 9, []],
    ['модератор, чужой', { ready: 7, remarks: 2 }, 'moderator', 9, []],
    ['поставщик, свой отправленный', { ...sent, waiting: 3 }, 'supplier', 7, []],
    // Возврат — автору.
    ['возвращён, клиент-автор', returned, 'client', 7, [RETURNED]],
    ['возвращён, сотрудник-автор', returned, 'moderator', 7, [RETURNED]],
    ['возвращён, поставщик-автор, с вопросами', { ...returned, ready: 7 }, 'supplier', 7, ['Ждут ответа: 3', RETURNED]],
    ['возвращён, клиент заказа сотрудника', returned, 'client', 3, []],
    ['возвращён, администратор', returned, 'admin', 9, []],
    ['возвращён, импортёр ведёт', { ...returned, ...led }, 'importer', 8, []],
    // Отклонённые — тому, кто ведёт; автору-клиенту — пока не отправлен.
    ['отклонённые, импортёр ведёт', { ...sent, rejected: 2, ...led }, 'importer', 8, ['Отклонено: 2']],
    ['отклонённые, администратор', { ...sent, rejected: 2, ...led }, 'admin', 9, ['Отклонено: 2']],
    ['отклонённые, клиент, отправлен', { ...sent, rejected: 2 }, 'client', 7, []],
    ['отклонённые, клиент, не отправлен', { rejected: 2 }, 'client', 7, ['Отклонено: 2']],
    // Маркировки клиенту открывает сервер — у сотрудника такого шага нет.
    ['все коды получены, ещё закрыты, администратор', done, 'admin', 9, []],
    ['все коды получены, ещё закрыты, импортёр ведёт', { ...done, ...led }, 'importer', 8, []],
    ['коды или отказ, ещё закрыты, администратор', { ...sent, received: 9, rejected: 1 }, 'admin', 9, ['Отклонено: 1']],
    ['возвращён с кодами, импортёр-автор', { ...done, sent: 0, ...returned, importerId: 7 }, 'importer', 7, [RETURNED]],
    // Нанести и отправить логистике.
    ['нанести, клиент-автор', { ...done, marksOpened: true, applied: 4, shipped: 4 }, 'client', 7, ['Нанесите коды: 6']],
    ['нанести, клиент заказа сотрудника', { ...done, marksOpened: true }, 'client', 3, ['Нанесите коды: 10']],
    ['нанести и отправить, поставщик', { ...done, marksOpened: true, applied: 6, shipped: 1, shippedPart: 2 }, 'supplier', 7, ['Нанесите коды: 4', 'Отправьте логистике: 5']],
    ['ушла только часть строки', { ...done, marksOpened: true, applied: 10, shipped: 9, shippedPart: 1 }, 'client', 7, ['Отправьте логистике: 1']],
    ['всё отправлено', { ...done, marksOpened: true, applied: 10, shipped: 10 }, 'client', 7, []],
    ['маркировки закрыты', { ...done, applied: 4 }, 'client', 7, []],
    ['чужая работа клиента, администратор', { ...done, marksOpened: true, applied: 4 }, 'admin', 9, []],
    ['клиент без входа, администратор', { ...done, marksOpened: true, applied: 4, clientNoLogin: true }, 'admin', 9, ['Нанесите коды: 6', 'Отправьте логистике: 4']],
    ['клиент без входа, модератор-автор', { ...done, marksOpened: true, clientNoLogin: true }, 'moderator', 7, ['Нанесите коды: 10']],
    ['клиент без входа, импортёр ведёт', { ...done, marksOpened: true, clientNoLogin: true, ...led }, 'importer', 8, ['Нанесите коды: 10']],
    ['клиент без входа, чужой импортёр', { ...done, marksOpened: true, clientNoLogin: true, ...led }, 'importer', 9, []],
    // Коды у импортёра: ввод в оборот и передача клиенту — в «Приёмке», в заказе это не его ход.
    ['держит коды, не все в обороте', { importer: 3, circulated: 1, handed: 1, holdsCodes: true }, 'importer', 9, []],
    ['держит коды, введены, но не переданы', { importer: 3, circulated: 3, handed: 1, clientWaiting: 1, holdsCodes: true }, 'importer', 9, []],
    ['кодов у импортёра нет', { importer: 3 }, 'importer', 9, []],
    ['коды у импортёра, администратор', { importer: 3, circulated: 1 }, 'admin', 9, []],
    ['ведёт заказ без входа и держит коды', { ...done, ...led, marksOpened: true, clientNoLogin: true, applied: 8, shipped: 5, importer: 5, circulated: 2, holdsCodes: true }, 'importer', 8,
      ['Нанесите коды: 2', 'Отправьте логистике: 3']],
  ])('%s', (_, extra, role, id, expected) => {
    expect(labels(extra, role, id)).toEqual(expected)
  })

  it('«Внимание»: плашки-сведения видны и без хода, шаги — после них и без повторов', () => {
    const order = item({ ...done, waiting: 2, ask: 3, marksOpened: true })
    expect(orderNotes(order, { id: 7, role: 'client' }).map((chip) => chip.label)).toEqual(['Ждут ответа: 2', 'Нанесите коды: 10'])
    expect(orderNotes(order, { id: 7, role: 'admin' })).toEqual([{ label: 'Ждут ответа: 2', tip: 'Ячеек без ответа: 3', stage: 0 }])
    expect(orderNotes(item({ ...done, marksOpened: true, applied: 10, shipped: 10 }), { id: 7, role: 'client' })).toEqual([])
  })

  it('«ждут ответа» у импортёра: заказ ведёт другой — ни плашки, ни в сумме; свободный — плашка, но не в сумме; свой — и там и там', () => {
    const viewer = { id: 9, role: 'importer' as const }
    const seen = (extra: Partial<MarkingFileSummary>) => {
      const order = item({ ...sent, waiting: 3, rejected: 1, ...extra })
      return [orderNotes(order, viewer).map((chip) => chip.label), orderCounts([order], viewer).waiting]
    }
    expect(seen({ importerId: 8 })).toEqual([['Отклонено: 1'], 0])
    expect(seen({ free: true })).toEqual([['Ждут ответа: 3', 'Отклонено: 1'], 0])
    expect(seen({ importerId: 9 })).toEqual([['Ждут ответа: 3', 'Отклонено: 1'], 3])
  })

  it.each<[string, Partial<MarkingFileSummary>, Role, number, boolean, string, string[]]>([
    ['клиент, свой отправленный с вопросами', { ...sent, waiting: 3 }, 'client', 7, false, 'На модерации', ['all', 'moderation']],
    ['клиент, свой: у всех строк коды или отказ, всё отправлено', { ...sent, received: 9, rejected: 1, marksOpened: true, applied: 9, shipped: 9 }, 'client', 7, false, 'Маркировки получены', ['all', 'done']],
    ['администратор, тот же с отказом', { ...sent, received: 9, rejected: 1, marksOpened: true, applied: 9, shipped: 9 }, 'admin', 9, false, 'Нужно действие', ['all', 'action']],
    ['возвращён с кодами, клиент-автор', { ...done, sent: 0, ...returned, ...led }, 'client', 7, false, 'Возвращён на доработку', ['all', 'action']],
    ['возвращён с кодами, администратор', { ...done, sent: 0, ...returned, ...led }, 'admin', 9, false, 'Возвращён на доработку', ['all']],
    ['возвращён с кодами, импортёр ведёт', { ...done, sent: 0, ...returned, ...led }, 'importer', 8, false, 'Возвращён на доработку', ['all']],
    ['возвращён без кодов, чужой', { ...returned }, 'client', 3, true, 'В работе', ['all']],
    ['возвращён с кодами, чужой', { ...done, sent: 0, ...returned }, 'client', 3, true, 'В работе', ['all']],
  ])('плашка и вкладка говорят одно: %s', (_, extra, role, id, foreign, label, tabs) => {
    const order = item(extra), viewer = { id, role }
    expect(orderBadge(order, foreign, orderSteps(order, viewer).length === 0).label).toBe(label)
    expect((['all', 'action', 'moderation', 'done'] as const).filter((tab) => inOrderTab(order, tab, viewer, foreign))).toEqual(tabs)
  })

  it('вкладки: ход чужой — не в «Нужно действие», а по ходу маркировки; с шагом «Маркировки получены» — в обеих', () => {
    const tabs = (extra: Partial<MarkingFileSummary>, role: Role) => (['all', 'action', 'moderation', 'done'] as const).filter((tab) => inOrderTab(item(extra), tab, { id: 7, role }))
    expect(tabs({ ...sent, waiting: 3 }, 'client')).toEqual(['all', 'moderation'])
    expect(tabs({ ...sent, waiting: 3 }, 'admin')).toEqual(['all', 'action'])
    expect(tabs({ ...done, marksOpened: true }, 'client')).toEqual(['all', 'action', 'done'])
    expect(tabs({}, 'client')).toEqual(['all'])
  })
})

describe('stepStages — этапы, где ход зрителя', () => {
  // Автор заказа — 7; коды получены у всех десяти строк, маркировки открыты.
  const opened = { sent: 10, received: 10, marksOpened: true }

  it.each<[string, Partial<MarkingFileSummary>, Role, number, number[]]>([
    ['нанести — «Коды нанесены»', opened, 'client', 7, [4]],
    ['отправить — «Отправлено логистике»', { ...opened, applied: 10, shipped: 4 }, 'client', 7, [5]],
    ['нанести и отправить — оба', { ...opened, applied: 6, shipped: 1 }, 'client', 7, [4, 5]],
    ['нанести и отправить, поставщик — оба', { ...opened, applied: 6, shipped: 1 }, 'supplier', 7, [4, 5]],
    ['нанести, клиент заказа сотрудника', opened, 'client', 3, [4]],
    ['свой неотправленный, строки ждут ответа — «Создано заявок»', { ready: 7 }, 'client', 7, [0]],
    ['свой отправленный, строки ждут ответа — ход не его', { sent: 10, waiting: 3 }, 'client', 7, []],
    ['замечания и возврат — шаги без этапа', { remarks: 2, returnedAt: '2026-12-08T10:00:00Z' }, 'client', 7, []],
    ['всё нанесено и отправлено', { ...opened, applied: 10, shipped: 10 }, 'client', 7, []],
    ['маркировки не открыты', { ...opened, marksOpened: false, applied: 6, shipped: 1 }, 'client', 7, []],
    ['импортёр держит коды — ход в «Приёмке», этапов нет', { importer: 5, circulated: 3, handed: 1, clientWaiting: 1, holdsCodes: true }, 'importer', 9, []],
    ['ведёт заказ без входа и держит коды — только работа за клиента', { ...opened, clientNoLogin: true, importerId: 8, applied: 8, shipped: 5, importer: 5, circulated: 2, holdsCodes: true }, 'importer', 8, [4, 5]],
    // Отвечать на вопросы отправленного заказа — администратору и импортёру, который его ведёт.
    ['строки ждут ответа, администратор', { sent: 10, waiting: 3, importerId: 8 }, 'admin', 9, [0]],
    ['строки ждут ответа, импортёр ведёт', { sent: 10, waiting: 3, importerId: 8 }, 'importer', 8, [0]],
    ['строки ждут ответа, чужой импортёр', { sent: 10, waiting: 3, importerId: 8 }, 'importer', 9, []],
    ['строки ждут ответа, модератор, свой заказ', { sent: 10, waiting: 3 }, 'moderator', 7, [0]],
    ['строки ждут ответа, модератор, чужой заказ', { sent: 10, waiting: 3 }, 'moderator', 9, []],
    ['нанести за клиента без входа, администратор', { ...opened, clientNoLogin: true }, 'admin', 9, [4]],
    ['нанести за клиента без входа, импортёр ведёт', { ...opened, clientNoLogin: true, importerId: 8 }, 'importer', 8, [4]],
    ['нанести, клиент входит сам, администратор', opened, 'admin', 9, []],
  ])('%s', (_, extra, role, id, expected) => {
    expect(stepStages(item(extra), { id, role })).toEqual(expected)
  })
})

describe('orderMatches', () => {
  it('по клиенту заказа (не создателю) и по имени файла без учёта регистра и ё/е, с пробелами по краям', () => {
    const order = item({ name: 'Заказ Ёлка.XLSX', clientName: 'Сёмин', createdByName: 'Импортер Пётр' })
    expect(orderMatches(order, 'ЗАКАЗ')).toBe(true)
    expect(orderMatches(order, 'елка')).toBe(true)
    expect(orderMatches(order, 'семин')).toBe(true)
    expect(orderMatches(item({ name: 'елка.xlsx' }), 'Ёлка')).toBe(true)
    expect(orderMatches(order, '  xlsx  ')).toBe(true)
    // Номер, скопированный со страницы, — с неразрывным пробелом.
    expect(orderMatches(item({ name: '№ 86' }), '№\u00A086')).toBe(true)
    expect(orderMatches(order, 'сапоги')).toBe(false)
    expect(orderMatches(order, 'пётр')).toBe(false)
  })

  it('пустой запрос находит всё', () => {
    expect(orderMatches(item(), '')).toBe(true)
    expect(orderMatches(item(), '   ')).toBe(true)
  })
})

describe('orderCounts', () => {
  it('заказы по вкладкам и сумма строк, ждущих ответа; маркировки получены, хода нет — в «Нужно действие» не попадает', () => {
    expect(orderCounts([item({ rows: 316, ready: 279 }), item({ ready: 4 }), item({ remarks: 1 }), finished(), item({ sent: 2 }), item()], { id: 7, role: 'admin' }))
      .toEqual({ all: 6, action: 3, done: 1, moderation: 1, waiting: 37 + 6 })
  })

  it('возвращённый на доработку — в «нужно действие»', () => {
    expect(orderCounts([item({ checkedRows: 10, returnedAt: '2026-12-08T10:00:00Z' }), item()], { id: 7, role: 'admin' }))
      .toEqual({ all: 2, action: 1, done: 0, moderation: 0, waiting: 0 })
  })

  it('пустой список — нули', () => {
    expect(orderCounts([], { id: 7, role: 'admin' })).toEqual({ all: 0, action: 0, done: 0, moderation: 0, waiting: 0 })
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

  it('держит коды заказа, который ведёт не он (и свободного), — тоже «Мои»', () => {
    const held = [item({ createdBy: 3, importerId: 9, holdsCodes: true }), item({ createdBy: 3, free: true, holdsCodes: true })]
    expect(held.map((order) => orderInScope(order, 'mine', 8))).toEqual([true, true])
    expect(scopeCounts([...orders, ...held], 8)).toEqual({ mine: 4, free: 2, all: 7 })
  })

  it('счётчики списков', () => {
    expect(scopeCounts(orders, 8)).toEqual({ mine: 2, free: 1, all: 5 })
    expect(scopeCounts([], 8)).toEqual({ mine: 0, free: 0, all: 0 })
  })

  it('свободный, где у каждой строки маркировка или отказ, — не в «Свободных»; одни отказы или не все строки — там', () => {
    const free = [item({ free: true, received: 9, rejected: 1 }), item({ free: true, received: 9 }), item({ free: true, rejected: 10 })]
    expect(free.map((order) => orderInScope(order, 'free', 8))).toEqual([false, true, true])
    expect(scopeCounts(free, 8)).toEqual({ mine: 0, free: 2, all: 3 })
  })
})

describe('cargoOrders: заказы логиста', () => {
  const line = (fileId: number, sourceRow: number, status: ShipmentItem['status'], extra: Partial<ShipmentItem> = {}): ShipmentItem =>
    ({ fileId, fileName: `заказ ${fileId}.xlsx`, sourceRow, name: 'Ботинки', article: `A-${fileId}${sourceRow}`, sizes: '36-1', count: 8, status, ...extra })
  const bill = (id: number, day: number, clientName: string, items: ShipmentItem[]): Shipment => ({
    id, status: 'sent', note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Карго', cargoDeleted: false, rejectedBySystem: false, codeCount: 8 * items.length,
    createdAt: `2026-12-${day}T10:00:00Z`, decidedAt: null, items,
  })
  const stock = (fileId: number, sourceRow: number, extra: Partial<CargoStockRow>): CargoStockRow => ({
    fileId, fileName: '', fileCreatedAt: '', clientName: '', sourceRow, name: '', article: '', sizes: '', atCargo: 0, sent: 0, accepted: 0, ...extra,
  })
  const returned = { boxes: null, count: 3, note: 'Не та модель', bySystem: false, at: '' }

  it('ждущие приёмки — первыми, дальше как у сервера; в накладных заказа — только его строки', () => {
    const orders = cargoOrders([item({ id: 3 }), item({ id: 2 }), item({ id: 1 })],
      [bill(12, 12, 'Alina', [line(1, 1, 'sent'), line(2, 1, 'accepted')]), bill(11, 11, 'Alina', [line(3, 1, 'accepted')])], [])
    expect(orders.map((order) => order.fileId)).toEqual([1, 3, 2])
    expect(orders[0].bills.map((one) => [one.id, one.items.length])).toEqual([[12, 1]])
  })

  it('строку отклонили и прислали снова — не отклонена; последней накладной отклонена — отклонена', () => {
    const resent = (status: ShipmentItem['status']) => cargoOrders([item({ rows: 1 })], [bill(12, 12, 'Alina', [line(1, 1, status)]), bill(11, 11, 'Alina', [line(1, 1, 'rejected')])], [])[0]
    expect([resent('sent'), resent('accepted'), resent('rejected')].map((order) => [order.waiting, order.rejected])).toEqual([[1, 0], [0, 0], [0, 1]])
    // Дослали в более раннюю накладную, которая ещё ждёт.
    expect(cargoOrders([item()], [bill(12, 12, 'Alina', [line(1, 1, 'rejected')]), bill(11, 11, 'Alina', [line(1, 1, 'sent')])], [])[0]).toMatchObject({ waiting: 1, rejected: 0 })
  })

  it('накладная от поставщика: клиент — из заказа, поставщик — отправитель', () => {
    expect(cargoOrders([item({ clientName: 'Волкова' })], [bill(12, 12, 'KNR', [line(1, 1, 'sent')]), bill(11, 11, 'Волкова', [line(1, 2, 'sent')])], [])[0])
      .toMatchObject({ client: 'Волкова', senders: ['KNR'] })
  })

  it('отклонено всё — заказа в списке сервера нет, он собран из накладной; клиент — orderClient, без него — отправитель', () => {
    const [order] = cargoOrders([], [bill(12, 12, 'KNR', [line(5, 1, 'rejected', { orderClient: 'Ким' }), line(5, 2, 'rejected')])], [])
    expect(order).toMatchObject({ fileId: 5, name: 'заказ 5.xlsx', client: 'Ким', senders: ['KNR'], rows: 2, rejected: 2, file: undefined })
    expect(cargoState(order, 'all')).toEqual({ tone: 'error', label: 'Отклонено' })
    expect(cargoAction(order, 'all')).toBeNull()
    expect(cargoOrders([], [bill(12, 12, 'KNR', [line(5, 1, 'rejected')])], [])[0]).toMatchObject({ client: 'KNR', senders: [] })
  })

  it('строк всего — вместе с отклонёнными, которых сервер в заказе не считает', () => {
    const [order] = cargoOrders([item({ rows: 1 })], [bill(12, 12, 'Alina', [line(1, 1, 'accepted'), line(1, 2, 'rejected')])], [stock(1, 1, { atCargo: 8 })])
    expect(order.rows).toBe(2)
    expect(cargoState(order, 'all').label).toBe('Принято: 1')
    expect(cargoState(order, 'rejected').label).toBe('Отклонено: 1')
  })

  it('статус, действие и вкладки: ждёт одна строка, вернул импортёр — другую', () => {
    const [order] = cargoOrders([item({ rows: 3 })], [bill(12, 12, 'Alina', [line(1, 1, 'sent'), line(1, 2, 'accepted'), line(1, 3, 'accepted')])],
      [stock(1, 2, { atCargo: 3, accepted: 5, returned }), stock(1, 3, { atCargo: 8 }), stock(9, 1, { atCargo: 1 })])
    expect(order.toSend).toEqual([{ index: 0, sourceRow: 2, count: 3 }, { index: 1, sourceRow: 3, count: 8 }])
    expect(cargoState(order, 'all').label).toBe('Ждёт приёмки: 1')
    expect(cargoState(order, 'gone').label).toBe('У импортёра: 1')
    expect((['take', 'send', 'gone', 'rejected', 'all'] as const).map((tab) => [inCargoTab(order, tab), cargoAction(order, tab)]))
      .toEqual([[true, 'take'], [false, 'take'], [true, null], [false, null], [true, 'take']])
  })

  it('отправить импортёру — только когда в заказе ничего не ждёт приёмки: все строки приняты или отклонены', () => {
    const send = (status: ShipmentItem['status'], waitingFile = 1) => {
      const [order] = cargoOrders([item({ rows: 2 })], [bill(13, 13, 'Alina', [line(waitingFile, 1, status)]), bill(12, 12, 'Alina', [line(1, 2, 'accepted')])], [stock(1, 2, { atCargo: 8 })])
        .filter((one) => one.fileId === 1)
      return [inCargoTab(order, 'send'), cargoAction(order, 'send'), cargoAction(order, 'all')]
    }
    expect(send('sent')).toEqual([false, 'take', 'take'])
    expect([send('accepted'), send('rejected')]).toEqual([[true, 'send', 'send'], [true, 'send', 'send']])
    // Ждёт строка другого заказа.
    expect(send('sent', 2)).toEqual([true, 'send', 'send'])
  })

  it('приоритет статуса: убираем то, что важнее, — виден следующий; тоны', () => {
    // Семь строк: ждёт, вернул импортёр, у логиста, ждёт импортёра, у импортёра, в обороте, у клиента; восьмая отклонена.
    const statuses = ['sent', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'rejected'] as const
    const rows = [stock(1, 2, { atCargo: 8, returned }), stock(1, 3, { atCargo: 8 }), stock(1, 4, { sent: 8 }), stock(1, 5, { accepted: 8 }), stock(1, 6, { accepted: 8 }), stock(1, 7, { accepted: 8 })]
    const state = (from: number, file: Partial<MarkingFileSummary> = { circulated: 2, handed: 1 }) => cargoState(cargoOrders([item({ rows: 7, ...file })],
      [bill(12, 12, 'Alina', statuses.map((status, at) => line(1, at + 1, at === 0 && from > 0 ? 'accepted' : status)))], rows.filter((row) => row.sourceRow > from))[0], 'all')
    expect(state(0)).toEqual({ tone: 'warn', label: 'Ждёт приёмки: 1' })
    // toSend — и возвращённая строка, и обычная, но статус считает только возвращённую.
    expect(state(1)).toEqual({ tone: 'error', label: 'Вернул импортёр: 1' })
    expect(state(2)).toEqual({ tone: 'ok', label: 'Принято: 1' })
    expect(state(3)).toEqual({ tone: 'ok', label: 'Отправлено импортёру: 1' })
    expect(state(4)).toEqual({ tone: 'ok', label: 'У импортёра: 1' })
    expect(state(5)).toEqual({ tone: 'ok', label: 'Введено в оборот: 1' })
    expect(state(6, { circulated: 1, handed: 1 })).toEqual({ tone: 'ok', label: 'У клиента: 1' })
    expect(state(7, {})).toEqual({ tone: 'error', label: 'Отклонено: 1' })
  })

  it('статус после отправки — где строки ближе всего к логисту', () => {
    const state = (file: Partial<MarkingFileSummary>, row: Partial<CargoStockRow>) => cargoState(cargoOrders([item({ rows: 2, ...file })], [], [stock(1, 1, row), stock(1, 2, { accepted: 8 })])[0], 'all').label
    expect(state({}, { sent: 8 })).toBe('Отправлено импортёру: 1')
    expect(state({ circulated: 1 }, { accepted: 8 })).toBe('У импортёра: 1')
    expect(state({ circulated: 2, handed: 1 }, { accepted: 8 })).toBe('Введено в оборот: 1')
    expect(state({ circulated: 2, handed: 2 }, { accepted: 8 })).toBe('У клиента')
  })

  it('поиск: клиент, отправитель, файл, накладная, артикул, код строки и одной коробки', () => {
    const [order] = cargoOrders([item({ clientName: 'Сёмин' })], [bill(86, 12, 'KNR', [line(1, 1, 'sent', { article: 'K23-08', boxCode: '15271-003' })])], [])
    for (const query of ['', 'семин', 'knr', 'заказ.xlsx', '86', '№ 86', '№86', 'k23-08', '15271', '15271-003', ' 15271-003-002 ']) expect(cargoMatches(order, query), query).toBe(true)
    for (const query of ['87', '15271-004', '15271-0031']) expect(cargoMatches(order, query), query).toBe(false)
  })
})
