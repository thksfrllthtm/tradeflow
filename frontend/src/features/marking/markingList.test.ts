import { describe, expect, it } from 'vitest'
import { CargoStockRow } from './importerShipmentsApi'
import { MarkingFileSummary, MarkingRow } from './markingApi'
import { CARGO_STAGE_TITLES, CargoOrder, CargoPlace, cargoAction, cargoGroupPage, cargoGroups, cargoMatches, cargoOrders, cargoPath, cargoPlace, cargoRows, cargoStageDetails, cargoStages, cargoStep, cargoStrip, daysText, hasStep, marksReady, orderAttention, orderBadge, orderInScope, orderMatches, orderNotes, orderStages, orderStatus, orderSteps, pageOrder, scopeCounts, stageDetails, stepStages, turnSteps, waitingRows } from './markingList'
import { Shipment, ShipmentItem } from './shipmentsApi'
import { Role } from '@/shared/types/user'

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, waiting: Math.max(0, (extra.rows ?? 10) - (extra.ready ?? 10)), ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina', clientId: 3, clientName: 'Alina',
  createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z', aiSkipped: false, shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, importerId: null, importerName: '', free: false, marksOpened: false, clientWaiting: 0, clientNoLogin: false, direct: 0, importerWaiting: 0, toCirculate: 0, toHand: 0, importerActs: false, editAsked: 0, editOpen: 0, rowsAsked: 0, ...extra,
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

  it('ушедшие импортёру напрямую (direct) — не в «логистике»: этапы 6 и 7 — без них, «Коды нанесены» и дальше импортёра — с ними; не меньше 0', () => {
    const done = (extra: Partial<MarkingFileSummary>) => orderStages(item({ ...finished(), applied: 9, ...extra })).slice(4).map((stage) => stage.done)
    expect(done({ shipped: 8, accepted: 6, importer: 5, circulated: 4, handed: 3, direct: 4 })).toEqual([9, 4, 2, 5, 4, 3])
    expect(done({ shipped: 5, accepted: 5, importer: 5, direct: 5 })).toEqual([9, 0, 0, 5, 0, 0])
    expect(done({ shipped: 2, accepted: 1, direct: 3 })).toEqual([9, 0, 0, 0, 0, 0])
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
  it('«Обрабатывается», без шагов и внимания; этапы — как есть', () => {
    const order = item({ parsing: true, ready: 4, ask: 9 })
    const viewer = { id: order.createdBy ?? 0, role: 'admin' as const }
    expect(orderBadge(order)).toEqual({ tone: 'info', label: 'Обрабатывается' })
    expect([orderSteps(order, viewer), orderNotes(order, viewer)]).toEqual([[], []])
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

  it('возвращён на доработку и не отправлен снова — «Нужно действие»; отправлен снова — как обычно', () => {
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
  it('черновик (не отправлен и не возвращён) — серая «Черновик» даже с вопросами и замечаниями; orderStatus — как раньше', () => {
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
  const zero = { applied: 0, shipped: 0, direct: 0, accepted: 0, importer: 0, circulated: 0, handed: 0 }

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

describe('stageDetails: отправлено без логистики', () => {
  it('«без логистики: N» — только у «Отправлено логистике» и «Принято логистикой», после «частично: N»; без прямых не пишется', () => {
    const order = { rows: 5, ready: 5, sent: 5, received: 5, applied: 5, shipped: 4, shippedPart: 1, accepted: 3, importer: 3 }
    expect(stageDetails(item({ ...order, direct: 3 })).slice(4, 8)).toEqual(['Коды нанесены: 5 из 5 строк',
      'Отправлено логистике: 1 из 5 строк · частично: 1 · без логистики: 3', 'Принято логистикой: 0 из 5 строк · без логистики: 3', 'У импортёра: 3 из 5 строк'])
    expect(stageDetails(item(order)).join()).not.toContain('без логистики')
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

  it('«Ваш ход» вперемешку: шаги — только из своих заказов', () => {
    const items = [item({ ready: 7 }), item({ ready: 4, createdBy: 8 }), item({ received: 9, rejected: 1, createdBy: 8 })]
    expect(turnSteps(items, { id: 7, role: 'client' })).toEqual([{ name: 'Ждут ответа', count: 3 }])
  })
})

describe('orderSteps — чей сейчас ход', () => {
  const labels = (extra: Partial<MarkingFileSummary>, role: Role, id = 7) => orderSteps(item(extra), { id, role }).map((step) => step.label)
  const sent = { rows: 10, ready: 10, sent: 10 }
  const done = { ...sent, received: 10 }
  const returned = { returnedAt: '2026-12-08T10:00:00Z' }
  const RETURNED = 'Исправьте и отправьте снова', SUBMIT = 'Отправьте на модерацию', CHECK = 'Проверьте таблицу'
  // Автор заказа — 7, клиент — 3, ведёт импортёр — 8, посторонний — 9.
  const led = { importerId: 8 }
  const chain = { importerWaiting: 4, toCirculate: 3, toHand: 2 }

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
    ['отклонённые, клиент, не отправлен', { rejected: 2, checked: true }, 'client', 7, ['Отклонено: 2', SUBMIT]],
    // Отправить на модерацию — автору готового черновика, кроме администратора и импортёра (вопросы и возврат — выше).
    ['готовый черновик, клиент-автор', { checked: true }, 'client', 7, [SUBMIT]],
    ['готовый черновик, поставщик-автор', { checked: true }, 'supplier', 7, [SUBMIT]],
    ['готовый черновик, модератор-автор', { checked: true }, 'moderator', 7, [SUBMIT]],
    // Непроверенную таблицу сервер на модерацию не примет: сначала проверка.
    ['непроверенный черновик, клиент-автор', {}, 'client', 7, [CHECK]],
    ['непроверенный черновик, модератор-автор', {}, 'moderator', 7, [CHECK]],
    ['готовый черновик, администратор-автор', {}, 'admin', 7, []],
    ['готовый черновик, импортёр-автор', { importerId: 7 }, 'importer', 7, []],
    ['готовый черновик, клиент заказа сотрудника', {}, 'client', 3, []],
    ['готовый черновик, чужой модератор', {}, 'moderator', 9, []],
    ['черновик с замечаниями', { remarks: 1 }, 'client', 7, ['Замечаний: 1']],
    ['черновик без строк', { rows: 0, ready: 0 }, 'client', 7, []],
    ['черновик обрабатывается', { parsing: true }, 'client', 7, []],
    ['уже отправлен', sent, 'supplier', 7, []],
    ['не отправлен, но все маркировки есть, модератор', { received: 9, rejected: 1 }, 'moderator', 7, ['Отклонено: 1']],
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
    ['клиент без входа, импортёр ведёт — только обрабатывает', { ...done, marksOpened: true, clientNoLogin: true, ...led }, 'importer', 8, []],
    ['клиент без входа, чужой импортёр', { ...done, marksOpened: true, clientNoLogin: true, ...led }, 'importer', 9, []],
    ['часть ушла без логистики — отправлена', { ...done, marksOpened: true, applied: 10, shipped: 7, direct: 4 }, 'client', 7, ['Отправьте логистике: 3']],
    // Коды у импортёра: приёмка, ввод в оборот и передача клиенту — только по его кодам и только ему.
    ['импортёр: принять, ввести, передать', { ...chain, holdsCodes: true }, 'importer', 9, ['Примите коды: 4', 'Введите в оборот: 3', 'Передайте клиенту: 2']],
    ['импортёр: всё передано, ждёт клиента', { importer: 3, circulated: 3, handed: 1, clientWaiting: 2, holdsCodes: true }, 'importer', 9, []],
    ['импортёр, кодов у него нет', { importer: 3 }, 'importer', 9, []],
    ['ходы импортёра, администратор', chain, 'admin', 9, []],
    ['ходы импортёра, модератор', chain, 'moderator', 9, []],
    ['ходы импортёра, логист', chain, 'cargo', 9, []],
    ['ходы импортёра, клиент', chain, 'client', 3, []],
    ['ходы импортёра, поставщик', { ...sent, ...chain }, 'supplier', 7, []],
    // Переданные коды принимает клиент заказа.
    ['ждут клиента, клиент заказа', { ...done, clientWaiting: 2 }, 'client', 3, ['Примите коды: 2']],
    ['ждут клиента, чужой клиент', { ...done, clientWaiting: 2 }, 'client', 7, []],
    ['ждут клиента, поставщик-автор', { ...done, clientWaiting: 2 }, 'supplier', 7, []],
    ['ждут клиента, поставщик с тем же id', { ...done, clientWaiting: 2 }, 'supplier', 3, []],
    ['ждут клиента, администратор', { ...done, clientWaiting: 2 }, 'admin', 3, []],
    ['ведёт заказ без входа и держит коды — за клиента не действует', { ...done, ...led, marksOpened: true, clientNoLogin: true, applied: 8, shipped: 5, importer: 5, circulated: 2, holdsCodes: true }, 'importer', 8,
      []],
    // Свой заказ импортёр ведёт и за клиента, который входит сам; заказ клиента, который он только ведёт, — нет.
    // Создал импортёр (importerActs): наносит и отправляет он, у клиента этого хода нет.
    ['создал импортёр, клиент', { ...done, marksOpened: true, applied: 8, shipped: 5, importerActs: true }, 'client', 3, []],
    ['создал импортёр, он сам', { ...done, marksOpened: true, applied: 8, shipped: 5, importerActs: true }, 'importer', 7, ['Нанесите коды: 2', 'Отправьте коды: 3']],
    // Клиент без входа: за него действует тот же импортёр, администратору хода тоже нет.
    ['создал импортёр, клиент без входа, администратор', { ...done, marksOpened: true, clientNoLogin: true, applied: 8, shipped: 5, importerActs: true }, 'admin', 3, []],
    ['создал импортёр, клиент принимает переданное', { ...done, marksOpened: true, applied: 8, shipped: 5, clientWaiting: 1, importerActs: true }, 'client', 3, ['Примите коды: 1']],
    ['импортёр создал сам', { ...done, marksOpened: true, applied: 8, shipped: 5 }, 'importer', 7, ['Нанесите коды: 2', 'Отправьте коды: 3']],
    ['импортёр создал сам, клиента удалили', { ...done, marksOpened: true, applied: 8, shipped: 5, clientId: null }, 'importer', 7, []],
    ['импортёр только ведёт, клиент входит', { ...done, ...led, marksOpened: true, applied: 8, shipped: 5 }, 'importer', 8, []],
    ['модератор создал, клиент входит', { ...done, marksOpened: true, applied: 8 }, 'moderator', 7, []],
    // Правка после кодов. Открытые строки — ход автора-владельца: он снова правит отправленный заказ (вопросы и замечания — тоже его).
    ['строки на правке, клиент-автор', { ...sent, editOpen: 2 }, 'client', 7, ['Измените строку: 2']],
    ['строки на правке с вопросами, поставщик-автор', { ...sent, editOpen: 1, waiting: 1, remarks: 2 }, 'supplier', 7, ['Ждут ответа: 1', 'Замечаний: 2', 'Измените строку: 1']],
    ['строк на правке нет — отправленный закрыт', { ...sent, editOpen: 0, waiting: 1 }, 'client', 7, []],
    ['строки на правке, заказ обрабатывается', { ...sent, editOpen: 2, waiting: 1, parsing: true }, 'client', 7, []],
    ['строки на правке, клиент чужого заказа', { ...sent, editOpen: 2, waiting: 1 }, 'client', 3, []],
    ['строки на правке, импортёр ведёт', { ...sent, ...led, editOpen: 2 }, 'importer', 8, []],
    ['строки на правке, администратор', { ...sent, ...led, editOpen: 2 }, 'admin', 9, []],
    ['строки на правке, логист', { ...sent, editOpen: 2 }, 'cargo', 9, []],
    // Просьбы изменить и добавить строки — тому, кто ведёт заказ.
    ['просьбы, импортёр ведёт', { ...sent, ...led, editAsked: 1, rowsAsked: 5 }, 'importer', 8, ['Разрешите правку: 1', 'Просят добавить строки: 5']],
    ['просьбы, администратор', { ...sent, ...led, editAsked: 3, rowsAsked: 2 }, 'admin', 9, ['Разрешите правку: 3', 'Просят добавить строки: 2']],
    ['просьба добавить строки без просьб о правке', { ...sent, ...led, rowsAsked: 2 }, 'importer', 8, ['Просят добавить строки: 2']],
    ['просьбы, чужой импортёр', { ...sent, ...led, editAsked: 1, rowsAsked: 5 }, 'importer', 9, []],
    ['просьбы, свободный заказ', { ...sent, free: true, editAsked: 1, rowsAsked: 5 }, 'importer', 8, []],
    ['просьбы, владелец ждёт ответа', { ...sent, editAsked: 1, rowsAsked: 5 }, 'client', 7, []],
    // Заказ вернули на доработку: просьба о строке с кодами осталась, но ответить на неё можно только после отправки.
    ['просьба в возвращённом заказе, администратор', { ...led, rows: 10, ready: 10, sent: 0, returnedAt: '2026-12-30T10:00:00Z', editAsked: 1 }, 'admin', 9, []],
    ['просьбы, модератор', { ...sent, editAsked: 1, rowsAsked: 5 }, 'moderator', 9, []],
    ['просьбы, логист', { ...sent, editAsked: 1, rowsAsked: 5 }, 'cargo', 9, []],
  ])('%s', (_, extra, role, id, expected) => {
    expect(labels(extra, role, id)).toEqual(expected)
  })

  it('«Отправьте на модерацию»: этап «Модерировано», та же плашка — во «Внимании»; статус — всё ещё «Черновик»', () => {
    const viewer = { id: 7, role: 'client' as const }, steps = [{ label: SUBMIT, stage: 1 }]
    expect(orderSteps(item({ checked: true }), viewer)).toEqual(steps)
    expect(orderNotes(item({ checked: true }), viewer)).toEqual(steps)
    expect(orderBadge(item({ checked: true }))).toEqual({ tone: '', label: 'Черновик' })
    // Не проверен — тот же этап, шаг «Проверьте таблицу».
    expect(orderNotes(item(), viewer)).toEqual([{ label: CHECK, stage: 1 }])
  })

  it('шаги «Приёмки»: этап, подсказка и плашка во «Внимании»; пока ИИ подбирает значения — нет', () => {
    const tip = 'Делается в «Приёмке»'
    const importer = { id: 9, role: 'importer' as const }, client = { id: 3, role: 'client' as const }
    const cases = [
      { extra: chain, viewer: importer, steps: [{ label: 'Примите коды: 4', tip, stage: 7 }, { label: 'Введите в оборот: 3', tip, stage: 8 }, { label: 'Передайте клиенту: 2', tip, stage: 9 }] },
      { extra: { clientWaiting: 2 }, viewer: client, steps: [{ label: 'Примите коды: 2', tip, stage: 9 }] },
    ]
    for (const { extra, viewer, steps } of cases) {
      const order = item({ ...done, ...extra })
      expect(orderSteps(order, viewer)).toEqual(steps)
      expect(orderNotes(order, viewer, true)).toEqual(steps)
      expect(orderSteps({ ...order, parsing: true }, viewer)).toEqual([])
    }
  })

  it('«Внимание»: плашки-сведения видны и без хода, шаги — после них и без повторов', () => {
    const order = item({ ...done, waiting: 2, ask: 3, remarks: 1, marksOpened: true })
    expect(orderNotes(order, { id: 7, role: 'client' }).map((chip) => chip.label)).toEqual(['Замечаний: 1', 'Нанесите коды: 10'])
    expect(orderNotes(order, { id: 7, role: 'admin' })).toEqual([{ label: 'Ждут ответа: 2', tip: 'Ячеек без ответа: 3', stage: 0 }, { label: 'Замечаний: 1' }])
    expect(orderNotes(item({ ...done, marksOpened: true, applied: 10, shipped: 10 }), { id: 7, role: 'client' })).toEqual([])
  })

  it.each<[string, Partial<MarkingFileSummary>, Role, number, boolean]>([
    ['клиент-автор, отправлен', sent, 'client', 7, false],
    ['поставщик-автор, отправлен', sent, 'supplier', 7, false],
    ['клиент-автор, не отправлен', {}, 'client', 7, true],
    ['модератор-автор, отправлен', sent, 'moderator', 7, true],
    ['чужой модератор', sent, 'moderator', 9, false],
    ['администратор', sent, 'admin', 9, true],
    ['импортёр ведёт', { ...sent, ...led }, 'importer', 8, true],
    ['чужой импортёр', { ...sent, ...led }, 'importer', 9, false],
    ['свободный, импортёр', { ...sent, free: true }, 'importer', 9, true],
  ])('«Ждут ответа» во «Внимании» — кто может ответить, и в свободном заказе; остальные плашки — всем: %s', (_, extra, role, id, asks) => {
    expect(orderNotes(item({ ...extra, waiting: 3, remarks: 1, rejected: 2, aiSkipped: true }), { id, role }).map((chip) => chip.label))
      .toEqual([...(asks ? ['Ждут ответа: 3'] : []), 'Замечаний: 1', 'Отклонено: 2', 'ИИ не проверял'])
  })

  it('«ждут ответа» у импортёра: заказ ведёт другой — ни плашки, ни в «Ваш ход»; свободный — плашка, но не ход; свой — и там и там', () => {
    const viewer = { id: 9, role: 'importer' as const }
    const seen = (extra: Partial<MarkingFileSummary>) => {
      const order = item({ ...sent, waiting: 3, rejected: 1, ...extra })
      return [orderNotes(order, viewer).map((chip) => chip.label), turnSteps([order], viewer).find((step) => step.name === 'Ждут ответа')?.count ?? 0]
    }
    expect(seen({ importerId: 8 })).toEqual([['Отклонено: 1'], 0])
    expect(seen({ free: true })).toEqual([['Ждут ответа: 3', 'Отклонено: 1'], 0])
    expect(seen({ importerId: 9 })).toEqual([['Ждут ответа: 3', 'Отклонено: 1'], 3])
  })

  it.each<[string, Partial<MarkingFileSummary>, Role, number, boolean, string]>([
    ['клиент, свой отправленный с вопросами', { ...sent, waiting: 3 }, 'client', 7, false, 'На модерации'],
    ['клиент, свой: у всех строк коды или отказ, всё отправлено', { ...sent, received: 9, rejected: 1, marksOpened: true, applied: 9, shipped: 9 }, 'client', 7, false, 'Маркировки получены'],
    ['администратор, тот же с отказом', { ...sent, received: 9, rejected: 1, marksOpened: true, applied: 9, shipped: 9 }, 'admin', 9, false, 'Нужно действие'],
    ['возвращён с кодами, клиент-автор', { ...done, sent: 0, ...returned, ...led }, 'client', 7, false, 'Возвращён на доработку'],
    ['возвращён с кодами, администратор', { ...done, sent: 0, ...returned, ...led }, 'admin', 9, false, 'Возвращён на доработку'],
    ['возвращён с кодами, импортёр ведёт', { ...done, sent: 0, ...returned, ...led }, 'importer', 8, false, 'Возвращён на доработку'],
    ['возвращён без кодов, чужой', { ...returned }, 'client', 3, true, 'В работе'],
    ['возвращён с кодами, чужой', { ...done, sent: 0, ...returned }, 'client', 3, true, 'В работе'],
  ])('плашка статуса — по ходу зрителя: %s', (_, extra, role, id, foreign, label) => {
    const order = item(extra), viewer = { id, role }
    expect(orderBadge(order, foreign, orderSteps(order, viewer).length === 0).label).toBe(label)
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
    ['готовый черновик — «Модерировано»', {}, 'client', 7, [1]],
    ['готовый черновик, импортёр-автор — хода нет', {}, 'importer', 7, []],
    ['замечания и возврат — шаги без этапа', { remarks: 2, returnedAt: '2026-12-08T10:00:00Z' }, 'client', 7, []],
    ['всё нанесено и отправлено', { ...opened, applied: 10, shipped: 10 }, 'client', 7, []],
    ['маркировки не открыты', { ...opened, marksOpened: false, applied: 6, shipped: 1 }, 'client', 7, []],
    ['импортёр: принять, ввести, передать — «У импортёра», «Введено в оборот», «У клиента»', { importerWaiting: 1, toCirculate: 2, toHand: 3 }, 'importer', 9, [7, 8, 9]],
    ['коды ждут клиента — «У клиента»', { clientWaiting: 1 }, 'client', 3, [9]],
    ['создал импортёр, клиент — нанести и отправить не его ход', { ...opened, applied: 6, shipped: 1, importerActs: true }, 'client', 3, []],
    ['создал импортёр, он сам — оба', { ...opened, applied: 6, shipped: 1, importerActs: true }, 'importer', 7, [4, 5]],
    ['ведёт заказ без входа и держит коды — за клиента не действует', { ...opened, clientNoLogin: true, importerId: 8, applied: 8, shipped: 5, importer: 5, circulated: 2, holdsCodes: true }, 'importer', 8, []],
    // Отвечать на вопросы отправленного заказа — администратору и импортёру, который его ведёт.
    ['строки ждут ответа, администратор', { sent: 10, waiting: 3, importerId: 8 }, 'admin', 9, [0]],
    ['строки ждут ответа, импортёр ведёт', { sent: 10, waiting: 3, importerId: 8 }, 'importer', 8, [0]],
    ['строки ждут ответа, чужой импортёр', { sent: 10, waiting: 3, importerId: 8 }, 'importer', 9, []],
    ['строки ждут ответа, модератор, свой заказ', { sent: 10, waiting: 3 }, 'moderator', 7, [0]],
    ['строки ждут ответа, модератор, чужой заказ', { sent: 10, waiting: 3 }, 'moderator', 9, []],
    ['нанести за клиента без входа, администратор', { ...opened, clientNoLogin: true }, 'admin', 9, [4]],
    ['клиент без входа, импортёр ведёт — хода нет', { ...opened, clientNoLogin: true, importerId: 8 }, 'importer', 8, []],
    ['нанести, клиент входит сам, администратор', opened, 'admin', 9, []],
  ])('%s', (_, extra, role, id, expected) => {
    expect(stepStages(item(extra), { id, role })).toEqual(expected)
  })
})

describe('turnSteps и hasStep — «Ваш ход» по заказам списка', () => {
  // Автор заказов — 7.
  const author = { id: 7, role: 'moderator' as const }, admin = { id: 9, role: 'admin' as const }, importer = { id: 9, role: 'importer' as const }
  const returnedAt = '2026-12-08T10:00:00Z'

  it('числа одного шага складываются по заказам; заказы без шагов не мешают', () => {
    expect(turnSteps([item({ ready: 7 }), item(), item({ ready: 0, remarks: 2 }), item({ remarks: 1 })], admin)).toEqual([{ name: 'Ждут ответа', count: 13 }, { name: 'Замечаний', count: 3 }])
  })

  it('шаг без числа — число заказов', () => {
    expect(turnSteps([item(), item({ returnedAt }), item(), item({ returnedAt }), item()], author))
      .toEqual([{ name: 'Исправьте и отправьте снова', count: 2 }, { name: 'Проверьте таблицу', count: 3 }])
  })

  it('шаги одного этапа — по алфавиту, как бы ни шли заказы', () => {
    const expected = [{ name: 'Замечаний', count: 2 }, { name: 'Исправьте и отправьте снова', count: 1 }]
    expect(turnSteps([item({ returnedAt }), item({ remarks: 2 })], author)).toEqual(expected)
    expect(turnSteps([item({ remarks: 2 }), item({ returnedAt })], author)).toEqual(expected)
  })

  it('порядок — по этапам, а не по заказам: вопросы, шаг без этапа, нанести, отправить, принять, ввести, передать', () => {
    const own = { id: 7, role: 'importer' as const }
    expect(turnSteps([
      item({ importerWaiting: 1, toCirculate: 2, toHand: 3 }),
      item({ sent: 10, received: 10, marksOpened: true, applied: 6, shipped: 1 }),
      item({ returnedAt }),
      item({ ready: 6 }),
    ], own)).toEqual([
      { name: 'Ждут ответа', count: 4 }, { name: 'Исправьте и отправьте снова', count: 1 }, { name: 'Нанесите коды', count: 4 }, { name: 'Отправьте коды', count: 5 },
      { name: 'Примите коды', count: 1 }, { name: 'Введите в оборот', count: 2 }, { name: 'Передайте клиенту', count: 3 },
    ])
  })

  it('пусто: заказов нет, шагов нет, ход чужой, файл обрабатывается', () => {
    expect(turnSteps([], admin)).toEqual([])
    expect(turnSteps([item(), finished()], admin)).toEqual([])
    expect(turnSteps([item({ ready: 7 })], importer)).toEqual([])
    expect(turnSteps([item({ ready: 7, parsing: true })], admin)).toEqual([])
  })

  it('hasStep: по полному имени шага без числа, для этого зрителя', () => {
    const order = item({ ready: 7, returnedAt })
    expect(['Ждут ответа', 'Исправьте и отправьте снова', 'Замечаний', 'Ждут', 'Ждут ответа: 3', ''].map((name) => hasStep(order, author, name))).toEqual([true, true, false, false, false, false])
    expect([hasStep(order, admin, 'Ждут ответа'), hasStep(order, admin, 'Исправьте и отправьте снова'), hasStep(order, importer, 'Ждут ответа')]).toEqual([true, false, false])
    expect(hasStep(item({ ready: 7, parsing: true }), admin, 'Ждут ответа')).toBe(false)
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

  it('коды заказа ждут его приёмки (importerWaiting), хотя ведёт не он и он их ещё не держит, — тоже «Мои»', () => {
    expect(orderInScope(item({ createdBy: 3, importerId: 9, importerWaiting: 2 }), 'mine', 8)).toBe(true)
    expect(orderInScope(item({ createdBy: 3, importerId: 9 }), 'mine', 8)).toBe(false)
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

// Заказы логиста: позиция накладной, накладная (день — декабря 2026) и строка склада. Время — местное (без Z): дни считаются по
// местному календарю.
const line = (fileId: number, sourceRow: number, status: ShipmentItem['status'], extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId, fileName: `заказ ${fileId}.xlsx`, sourceRow, name: 'Ботинки', article: `A-${fileId}${sourceRow}`, sizes: '36-1', count: 8, status, ...extra })
const bill = (id: number, day: number, clientName: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status: 'sent', note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Карго', cargoDeleted: false, rejectedBySystem: false, codeCount: 8 * items.length,
  createdAt: on(day), decidedAt: null, items, ...extra,
})
const stock = (fileId: number, sourceRow: number, extra: Partial<CargoStockRow>): CargoStockRow => ({
  fileId, fileName: '', fileCreatedAt: '', clientName: '', sourceRow, name: '', article: '', sizes: '', atCargo: 0, sent: 0, accepted: 0, ...extra,
})
const on = (day: number, time = '10:00') => `2026-12-${day}T${time}:00`
const returned = { boxes: null, count: 3, note: 'Не та модель', bySystem: false, at: on(20) }
// «Сейчас» — утро 22 декабря.
const NOW = new Date(2026, 11, 22, 9)
// Заказ 1 с одной накладной от 19 декабря.
const cargoOrder = (rows: number, items: ShipmentItem[], stocks: CargoStockRow[] = [], file: Partial<MarkingFileSummary> = {}) =>
  cargoOrders([item({ rows, ...file })], [bill(12, 19, 'Alina', items)], stocks)[0]
// Заказ из одной строки (8 кодов) целиком в этом месте; since — с какого дня он в пути.
const placed = (fileId: number, place: CargoPlace, since = 22): CargoOrder => cargoOrders(place === 'rejected' ? [] : [item({ id: fileId, rows: 1 })],
  [bill(fileId, 19, 'Alina', [line(fileId, 1, place === 'take' ? 'sent' : place === 'rejected' ? 'rejected' : 'accepted')])],
  { take: [], stock: [stock(fileId, 1, { atCargo: 8 })], way: [stock(fileId, 1, { sent: 8, sentAt: on(since), sentSince: on(since) })], importer: [stock(fileId, 1, { accepted: 8 })], client: [stock(fileId, 1, { accepted: 8, circulated: 8, handed: 8 })], rejected: [] }[place])[0]

describe('cargoOrders: заказы логиста', () => {
  it('ждущие приёмки — первыми, дальше как у сервера; в накладных заказа — только его строки', () => {
    const orders = cargoOrders([item({ id: 3 }), item({ id: 2 }), item({ id: 1 })],
      [bill(12, 12, 'Alina', [line(1, 1, 'sent'), line(2, 1, 'accepted')]), bill(11, 11, 'Alina', [line(3, 1, 'accepted')])], [])
    expect(orders.map((order) => order.fileId)).toEqual([1, 3, 2])
    expect(orders[0].bills.map((one) => [one.id, one.items.length])).toEqual([[12, 1]])
  })

  it('строку отклонили и прислали снова — не отклонена; последней накладной отклонена — отклонена', () => {
    const resent = (status: ShipmentItem['status']) => cargoOrders([item({ rows: 1 })], [bill(12, 12, 'Alina', [line(1, 1, status)]), bill(11, 11, 'Alina', [line(1, 1, 'rejected')])], [])[0]
    expect([resent('sent'), resent('accepted'), resent('rejected')].map((order) => [order.waiting, order.rejected, cargoPlace(order)])).toEqual([[1, 0, 'take'], [0, 0, 'stock'], [0, 1, 'rejected']])
    // Дослали в более раннюю накладную, которая ещё ждёт.
    expect(cargoOrders([item()], [bill(12, 12, 'Alina', [line(1, 1, 'rejected')]), bill(11, 11, 'Alina', [line(1, 1, 'sent')])], [])[0]).toMatchObject({ waiting: 1, rejected: 0 })
  })

  it('накладная от поставщика: клиент — из заказа, поставщик — отправитель', () => {
    expect(cargoOrders([item({ clientName: 'Волкова' })], [bill(12, 12, 'KNR', [line(1, 1, 'sent')]), bill(11, 11, 'Волкова', [line(1, 2, 'sent')])], [])[0])
      .toMatchObject({ client: 'Волкова', senders: ['KNR'] })
  })

  it('отклонено всё — заказа в списке сервера нет, он собран из накладной; клиент — orderClient, без него — отправитель; кодов — в отклонённых строках', () => {
    const [order] = cargoOrders([], [bill(12, 12, 'KNR', [line(5, 1, 'rejected', { orderClient: 'Ким' }), line(5, 2, 'rejected', { count: 5 })])], [])
    expect(order).toMatchObject({ fileId: 5, name: 'заказ 5.xlsx', client: 'Ким', senders: ['KNR'], rows: 2, rejected: 2, file: undefined, codes: 13 })
    expect(order.at).toEqual({ take: 0, stock: 0, way: 0, importer: 0, client: 0 })
    expect([cargoPlace(order), cargoAction(order)]).toEqual(['rejected', null])
    expect(cargoOrders([], [bill(12, 12, 'KNR', [line(5, 1, 'rejected')])], [])[0]).toMatchObject({ client: 'KNR', senders: [] })
  })

  it('строк всего — вместе с отклонёнными, которых сервер в заказе не считает; их кодов в числе заказа нет', () => {
    const order = cargoOrder(1, [line(1, 1, 'accepted'), line(1, 2, 'rejected')], [stock(1, 1, { atCargo: 8 })])
    expect(order).toMatchObject({ rows: 2, rejected: 1, codes: 8 })
    expect([cargoPlace(order), cargoStep(order, NOW).note]).toEqual(['stock', 'на складе 1 строка из 2'])
  })

  it('смесь: ждёт одна строка, вернул импортёр — другую, третья на складе; строки чужого заказа не в счёт', () => {
    const order = cargoOrder(3, [line(1, 1, 'sent'), line(1, 2, 'accepted'), line(1, 3, 'accepted')],
      [stock(1, 2, { atCargo: 3, accepted: 5, returned }), stock(1, 3, { atCargo: 8 }), stock(9, 1, { atCargo: 1 })])
    expect(order).toMatchObject({ waiting: 1, returned: 1, sent: 0, accepted: 1, toSend: [{ sourceRow: 2, count: 3 }, { sourceRow: 3, count: 8 }] })
    expect(order.stock.map((row) => row.sourceRow)).toEqual([2, 3])
    expect([cargoPlace(order), cargoAction(order)]).toEqual(['take', 'take'])
  })

  it('отправить импортёру — только когда в заказе ничего не ждёт приёмки: все строки приняты или отклонены', () => {
    const send = (status: ShipmentItem['status'], waitingFile = 1) => {
      const [order] = cargoOrders([item({ rows: 2 })], [bill(13, 13, 'Alina', [line(waitingFile, 1, status)]), bill(12, 12, 'Alina', [line(1, 2, 'accepted')])], [stock(1, 2, { atCargo: 8 })])
        .filter((one) => one.fileId === 1)
      return [cargoPlace(order), cargoAction(order)]
    }
    expect(send('sent')).toEqual(['take', 'take'])
    expect([send('accepted'), send('rejected')]).toEqual([['stock', 'send'], ['stock', 'send']])
    // Ждёт строка другого заказа.
    expect(send('sent', 2)).toEqual(['stock', 'send'])
  })

  it('at — кодов в каждом месте, codes — их сумма; у импортёра — без переданных клиенту', () => {
    const order = cargoOrders([item({ rows: 4 })], [bill(13, 13, 'Alina', [line(1, 1, 'sent', { count: 5 })]), bill(12, 12, 'Alina', [line(1, 1, 'sent'), line(1, 2, 'accepted'), line(1, 3, 'accepted'), line(1, 4, 'accepted')])],
      [stock(1, 2, { atCargo: 3, sent: 1 }), stock(1, 3, { atCargo: 2, sent: 4 }), stock(1, 4, { accepted: 10, circulated: 7, handed: 6 })])[0]
    // Строка 1 ждёт в двух накладных: 5 + 8.
    expect(order.at).toEqual({ take: 13, stock: 5, way: 5, importer: 4, client: 6 })
    expect(order.codes).toBe(33)
    // Старый сервер: handed нет — всё принятое у импортёра.
    expect(cargoOrder(1, [line(1, 1, 'accepted')], [stock(1, 1, { accepted: 8 })]).at).toMatchObject({ importer: 8, client: 0 })
  })

  it('importers — кому отправлено и кто принял, без повторов и пустых', () => {
    const importers = (...rows: Partial<CargoStockRow>[]) => cargoOrder(3, [], rows.map((row, index) => stock(1, index + 1, row))).importers
    expect(importers({ sentTo: 'ТОО Импорт, Ли Импорт', acceptedBy: '' }, { acceptedBy: 'Ли Импорт, Ким' }, { atCargo: 8 })).toEqual(['ТОО Импорт', 'Ли Импорт', 'Ким'])
    expect(importers({ atCargo: 8 }, { sentTo: '' })).toEqual([])
  })

  it('importerBills — номера накладных импортёру, ждущих и принятых, без повторов; заказ находится и по ним', () => {
    const order = cargoOrder(3, [], [stock(1, 1, { sentBills: '20588, 20589' }), stock(1, 2, { sentBills: '20589', acceptedBills: '20101' }), stock(1, 3, { sentBills: '', acceptedBills: '' })])
    expect(order.importerBills).toEqual(['20588', '20589', '20101'])
    for (const query of ['20588', '№ 20589', '№20101']) expect(cargoMatches(order, query), query).toBe(true)
    expect(cargoMatches(order, '20590')).toBe(false)
    // Старый сервер номеров не отдаёт.
    expect(cargoOrder(3, [], [stock(1, 1, { sent: 8 })]).importerBills).toEqual([])
  })

  it('поиск: клиент, отправитель, файл, накладная, артикул, код строки и одной коробки', () => {
    const [order] = cargoOrders([item({ clientName: 'Сёмин' })], [bill(86, 12, 'KNR', [line(1, 1, 'sent', { article: 'K23-08', boxCode: '15271-003' })])], [])
    for (const query of ['', 'семин', 'knr', 'заказ.xlsx', '86', '№ 86', '№86', 'k23-08', '15271', '15271-003', ' 15271-003-002 ']) expect(cargoMatches(order, query), query).toBe(true)
    for (const query of ['87', '15271-004', '15271-0031']) expect(cargoMatches(order, query), query).toBe(false)
  })
})

describe('cargoPlace и cargoAction: место заказа и следующее действие', () => {
  it('порядок мест: убираем то, что ближе к началу цепочки, — видно следующее', () => {
    // Шесть строк: ждёт, у логиста, в пути, у импортёра, у клиента; шестая отклонена.
    const statuses = ['sent', 'accepted', 'accepted', 'accepted', 'accepted', 'rejected'] as const
    const rows = [stock(1, 2, { atCargo: 8 }), stock(1, 3, { sent: 8 }), stock(1, 4, { accepted: 8, circulated: 8, handed: 7 }), stock(1, 5, { accepted: 8, circulated: 8, handed: 8 })]
    const state = (from: number) => {
      const order = cargoOrder(5, statuses.map((status, index) => line(1, index + 1, index === 0 && from > 0 ? 'accepted' : status)), rows.filter((row) => row.sourceRow > from))
      return [cargoPlace(order), cargoAction(order)]
    }
    expect([0, 1, 2, 3, 4, 5].map(state)).toEqual([['take', 'take'], ['stock', 'send'], ['way', null], ['importer', null], ['client', null], ['rejected', null]])
  })

  it('кодов нет нигде и отклонённых нет — остаётся «на складе», но отправлять нечего', () => {
    const order = cargoOrder(1, [line(1, 1, 'accepted')])
    expect([cargoPlace(order), cargoAction(order), order.codes]).toEqual(['stock', null, 0])
  })
})

describe('daysText', () => {
  it.each([[0, 'сегодня'], [1, '1 день'], [3, '3 дня'], [5, '5 дней'], [11, '11 дней'], [21, '21 день']])('%i — «%s»', (days, text) => {
    expect(daysText(days)).toBe(text)
  })
})

describe('cargoStep: сколько дней заказ на своём месте и что с ним', () => {
  const taken = (sourceRow: number, day = 19, extra: Partial<ShipmentItem> = {}) => line(1, sourceRow, 'accepted', { decidedAt: on(day), ...extra })
  const held = (sourceRow: number, extra: Partial<CargoStockRow> = {}) => stock(1, sourceRow, { atCargo: 8, ...extra })
  const lines = (count: number, status: ShipmentItem['status'], from = 1) => Array.from({ length: count }, (_, index) => line(1, from + index, status))
  const importer = (extra: Partial<CargoStockRow> = {}) => stock(1, 1, { accepted: 8, acceptedAt: on(10), ...extra })
  const client = (sourceRow: number, handedAt?: string) => stock(1, sourceRow, { accepted: 8, circulated: 8, handed: 8, handedAt })

  it.each<[string, CargoOrder, ReturnType<typeof cargoStep>]>([
    ['ждёт одна строка — вся', cargoOrder(1, lines(1, 'sent')), { days: 3, slow: true, note: 'ждёт 1 строка' }],
    ['ждут не все строки', cargoOrder(6, [...lines(4, 'sent'), ...lines(2, 'accepted', 5)]), { days: 3, slow: true, note: 'ждут 4 строки из 6' }],
    ['ждут две накладные — дни от ранней из ждущих, принятая не в счёт',
      cargoOrders([item({ rows: 3 })], [bill(14, 21, 'Alina', [line(1, 1, 'sent')]), bill(13, 20, 'Alina', [line(1, 2, 'sent')]), bill(12, 10, 'Alina', [line(1, 3, 'accepted')])], [])[0],
      { days: 2, slow: false, note: 'ждут 2 строки из 3' }],
    ['склад: приняты все строки — дни от самой ранней приёмки', cargoOrder(2, [taken(1, 20), taken(2, 18)], [held(1), held(2)]), { days: 4, slow: true, note: 'принято полностью' }],
    ['склад: часть строк; ушедшая со склада на дни не влияет', cargoOrder(5, [taken(1, 21), taken(2, 21), taken(3, 11)], [held(1), held(2), stock(1, 3, { sent: 8, sentAt: on(12), sentSince: on(12) })]),
      { days: 1, slow: false, note: 'на складе 2 строки из 5' }],
    ['склад: вернул импортёр — дни от возврата, а не от приёмки; важнее недостачи', cargoOrder(1, [taken(1, 11, { missing: 2 })], [held(1, { returned })]),
      { days: 2, slow: false, note: 'вернул импортёр: 1 строка', tone: 'error' }],
    ['склад: не приехали коробки', cargoOrder(2, [taken(1, 19, { missing: 4, missingBoxes: ['1-001'] }), taken(2, 19, { missing: 4, missingBoxes: ['2-001'] })], [held(1), held(2)]),
      { days: 3, slow: true, note: 'не приехало 2 коробки', tone: 'error' }],
    ['склад: не приехала одна коробка', cargoOrder(1, [taken(1, 22, { missing: 4, missingBoxes: ['1-001'] })], [held(1)]), { days: 0, slow: false, note: 'не приехала 1 коробка', tone: 'error' }],
    ['склад: коробки не известны — кодов', cargoOrder(1, [taken(1, 22, { missing: 48, missingBoxes: [] })], [held(1)]), { days: 0, slow: false, note: 'не приехало 48 кодов', tone: 'error' }],
    ['склад: даты приёмки нет', cargoOrder(1, [line(1, 1, 'accepted')], [held(1)]), { days: null, slow: false, note: 'принято полностью' }],
    ['склад: дата возврата пустая', cargoOrder(1, [taken(1)], [held(1, { returned: { ...returned, at: '' } })]), { days: null, slow: false, note: 'вернул импортёр: 1 строка', tone: 'error' }],
    ['склад пуст', cargoOrder(1, [taken(1)]), { days: null, slow: false, note: 'кодов на складе нет' }],
    // У строки 2 последняя отправка (21-го) уже принята, а ждёт импортёра ранняя (19-го).
    ['в пути — от самой ранней ещё не принятой отправки, а не от последней; принятая строка не в счёт', cargoOrder(3, [], [stock(1, 1, { sent: 8, sentAt: on(20), sentSince: on(20) }), stock(1, 2, { sent: 8, accepted: 3, sentAt: on(21), sentSince: on(19) }), stock(1, 3, { accepted: 8, sentAt: on(10) })]),
      { days: 3, slow: true, note: 'импортёр ещё не принял' }],
    ['в пути: старый сервер, даты нет', cargoOrder(1, [], [stock(1, 1, { sent: 8 })]), { days: null, slow: false, note: 'импортёр ещё не принял' }],
    ['у импортёра: 12 дней — не «долго»: ход не логиста', cargoOrder(1, [], [importer()]), { days: 12, slow: false, note: 'принято импортёром' }],
    ['у импортёра: строка, целиком переданная клиенту, на дни не влияет', cargoOrder(2, [], [importer({ circulated: 8, handed: 8 }), stock(1, 2, { accepted: 8, handed: 3, acceptedAt: on(17) })]), { days: 5, slow: false, note: 'принято импортёром' }],
    ['у импортёра: часть в обороте', cargoOrder(12, [], [importer()], { circulated: 8 }), { days: 12, slow: false, note: 'в обороте 8 строк из 12' }],
    ['у импортёра: часть у клиента — важнее оборота', cargoOrder(6, [], [importer()], { circulated: 5, handed: 4 }), { days: 12, slow: false, note: 'у клиента 4 строки из 6' }],
    ['у клиента — дата самой поздней передачи, дней нет', cargoOrder(2, [], [client(1, on(22, '08:00')), client(2, on(14))]), { days: null, slow: false, note: 'передано 22.12' }],
    ['у клиента: передано в прошлом году — с годом', cargoOrder(1, [], [client(1, '2025-12-30T10:00:00')]), { days: null, slow: false, note: 'передано 30.12.2025' }],
    ['у клиента: даты нет', cargoOrder(1, [], [client(1)]), { days: null, slow: false, note: 'передано' }],
    ['отклонено: причина строки', cargoOrder(1, [line(1, 1, 'rejected', { note: ' Не тот рейс ' })]), { days: null, slow: false, note: 'Не тот рейс', tone: 'error' }],
    ['отклонено: у строки причины нет — причина накладной', cargoOrders([], [bill(12, 19, 'Alina', [line(1, 1, 'rejected')], { note: 'Мокрые коробки' })], [])[0], { days: null, slow: false, note: 'Мокрые коробки', tone: 'error' }],
    ['отклонено дважды — причина последней накладной', cargoOrders([], [bill(11, 11, 'Alina', [line(1, 1, 'rejected', { note: 'Старая' })]), bill(12, 12, 'Alina', [line(1, 1, 'rejected', { note: 'Новая' })])], [])[0],
      { days: null, slow: false, note: 'Новая', tone: 'error' }],
    ['отклонено без причины', cargoOrder(1, [line(1, 1, 'rejected')]), { days: null, slow: false, note: 'отклонено', tone: 'error' }],
  ])('%s', (_, order, step) => {
    expect(cargoStep(order, NOW)).toEqual(step)
  })

  it.each([[on(22, '08:59'), 0, false], [on(21, '23:59'), 1, false], [on(20, '00:01'), 2, false], [on(19, '23:59'), 3, true], ['2026-11-30T10:00:00', 22, true], [on(23), 0, false]])(
    'дни — календарные, а не по 24 часа: отправлено %s — %i, долго — %s', (sentAt, days, slow) => {
      expect(cargoStep(cargoOrder(1, [], [stock(1, 1, { sent: 8, sentAt, sentSince: sentAt })]), NOW)).toMatchObject({ days, slow })
    })
})

describe('cargoStrip: полоса «Где товар»', () => {
  it('пять мест по порядку: коды — там, где лежат, заказы — по группе; коды места только у заказов других групп — «в N заказах»', () => {
    // Заказ 2 — «на складе» (есть что отправить), но часть его кодов в пути, у импортёра и у клиента.
    const split = cargoOrders([item({ id: 2, rows: 3 })], [bill(2, 19, 'Alina', [line(2, 1, 'accepted'), line(2, 2, 'accepted')])],
      [stock(2, 1, { atCargo: 1, sent: 2, sentAt: on(10), sentSince: on(10) }), stock(2, 2, { accepted: 14, circulated: 5, handed: 4 })])
    expect(cargoStrip([placed(1, 'take'), ...split, placed(3, 'importer'), placed(4, 'rejected')], NOW)).toEqual([
      { place: 'take', title: 'Едет к вам', codes: 8, unit: 'кодов', count: 1, sub: '1 заказ ждёт приёмки', mine: true },
      { place: 'stock', title: 'У вас на складе', codes: 1, unit: 'код', count: 1, sub: '1 заказ можно отправить', mine: true },
      { place: 'way', title: 'В пути к импортёру', codes: 2, unit: 'кода', count: 0, sub: 'в 1 заказе', mine: false },
      { place: 'importer', title: 'У импортёра', codes: 18, unit: 'кодов', count: 1, sub: '1 заказ', mine: false },
      { place: 'client', title: 'У клиента', codes: 4, unit: 'кода', count: 0, sub: 'в 1 заказе', mine: false },
    ])
  })

  it('коды места в нескольких заказах других групп — «в 2 заказах», хода нет; заказ без кодов (ответы разошлись) в «можно отправить» не входит', () => {
    // Оба заказа ждут приёмки, а часть их кодов уже на складе; у заказа 3 накладная принята, а кодов нет нигде.
    const waiting = [1, 2].map((id) => cargoOrders([item({ id, rows: 2 })], [bill(id, 19, 'Alina', [line(id, 1, 'sent'), line(id, 2, 'accepted')])], [stock(id, 2, { atCargo: 8 })])[0])
    const empty = cargoOrders([item({ id: 3, rows: 1 })], [bill(3, 19, 'Alina', [line(3, 1, 'accepted')])], [])[0]
    expect(cargoStrip([...waiting, empty], NOW).slice(0, 2).map(({ codes, count, sub, mine }) => [codes, count, sub, mine])).toEqual([[16, 2, '2 заказа ждут приёмки', true], [16, 0, 'в 2 заказах', false]])
  })

  it('заказов нет — нули, хода нет', () => {
    expect(cargoStrip([], NOW).map(({ place, codes, unit, sub, mine, tone }) => [place, codes, unit, sub, mine, tone]))
      .toEqual(['take', 'stock', 'way', 'importer', 'client'].map((place) => [place, 0, 'кодов', 'нет заказов', false, undefined]))
  })

  it.each<[CargoPlace, number[], string, boolean, 'warn' | undefined]>([
    ['take', [22, 22], '2 заказа ждут приёмки', true, undefined],
    ['stock', [22, 22, 22], '3 заказа можно отправить', true, undefined],
    ['way', [20], '1 заказ', false, undefined],
    ['way', [19], '1 заказ · не принят 3 дня', false, 'warn'],
    ['way', [21, 17], '2 заказа · не приняты 5 дней', false, 'warn'],
    ['way', [21, 20], '2 заказа', false, undefined],
    ['importer', [22, 22], '2 заказа', false, undefined],
    ['client', [22], '1 заказ передан полностью', false, undefined],
    ['client', [22, 22], '2 заказа переданы полностью', false, undefined],
  ])('%s, с каких дней — %j: «%s»', (place, days, sub, mine, tone) => {
    const segment = cargoStrip(days.map((day, index) => placed(index + 1, place, day)), NOW).find((one) => one.place === place)
    expect([segment?.count, segment?.codes, segment?.sub, segment?.mine, segment?.tone]).toEqual([days.length, days.length * 8, sub, mine, tone])
  })
})

describe('cargoRows: строки раскрытого заказа', () => {
  const part = (label: string, count: number, tone: 'ok' | 'warn' | 'error' = 'ok', note = '') => ({ label, tone, count, note })
  const row = (item: Partial<ShipmentItem> | null, stocked?: Partial<CargoStockRow>) => {
    const { codes, parts, since } = cargoRows(cargoOrder(1, item ? [line(1, 1, 'accepted', item)] : [], stocked ? [stock(1, 1, stocked)] : []))[0]
    return { codes, parts, since }
  }

  it.each<[string, ReturnType<typeof row>, ReturnType<typeof row>]>([
    ['ждёт приёмки — с даты накладной', row({ status: 'sent' }), { codes: 8, parts: [part('Ждёт приёмки', 8, 'warn')], since: on(19) }],
    ['на складе — с даты приёмки', row({ decidedAt: on(20) }, { atCargo: 8 }), { codes: 8, parts: [part('У вас на складе', 8)], since: on(20) }],
    ['на складе, приехало не всё', row({ decidedAt: on(20), missing: 3 }, { atCargo: 5 }), { codes: 5, parts: [part('У вас на складе', 5, 'ok', 'не приехало 3 кода')], since: on(20) }],
    ['часть вернул импортёр, часть у него', row({ decidedAt: on(11) }, { atCargo: 3, accepted: 5, acceptedAt: on(18), returned }),
      { codes: 8, parts: [part('Вернул импортёр', 3, 'error', 'у вас на складе · Не та модель'), part('У импортёра', 5)], since: on(20) }],
    ['вернул без причины', row({}, { atCargo: 3, returned: { ...returned, note: ' ', at: '' } }), { codes: 3, parts: [part('Вернул импортёр', 3, 'error', 'у вас на складе')], since: null }],
    ['в пути — с самой ранней ещё не принятой отправки, а не с последней', row({}, { sent: 6, accepted: 2, sentAt: on(16), sentSince: on(12), acceptedAt: on(17) }),
      { codes: 8, parts: [part('В пути к импортёру', 6), part('У импортёра', 2)], since: on(12) }],
    ['часть на складе, часть в пути', row({ decidedAt: on(11) }, { atCargo: 2, sent: 6, sentTo: 'Ли Импорт', sentAt: on(12), sentSince: on(12) }),
      { codes: 8, parts: [part('У вас на складе', 2), part('В пути к импортёру', 6, 'ok', 'Ли Импорт')], since: on(11) }],
    ['часть у импортёра, часть в обороте, часть у клиента', row({}, { accepted: 10, circulated: 6, handed: 2, acceptedAt: on(13), circulatedAt: on(14), handedAt: on(15) }),
      { codes: 10, parts: [part('У импортёра', 4), part('Введено в оборот', 4), part('У клиента', 2)], since: on(13) }],
    ['в обороте и у клиента', row({}, { accepted: 8, circulated: 8, handed: 3, acceptedAt: on(13), circulatedAt: on(14), handedAt: on(15) }),
      { codes: 8, parts: [part('Введено в оборот', 5), part('У клиента', 3)], since: on(14) }],
    ['отклонена — с причиной и датой решения', row({ status: 'rejected', decidedAt: on(20), note: 'Не тот рейс' }), { codes: 8, parts: [part('Отклонено', 8, 'error', 'Не тот рейс')], since: on(20) }],
    ['принята, а на складе её нет', row({}), { codes: 0, parts: [], since: null }],
  ])('%s', (_, actual, expected) => {
    expect(actual).toEqual(expected)
  })

  it('отклонили и прислали снова — «Ждёт приёмки», отказа уже нет', () => {
    const [order] = cargoOrders([item({ rows: 1 })], [bill(13, 20, 'Alina', [line(1, 1, 'sent')]), bill(12, 19, 'Alina', [line(1, 1, 'rejected')])], [])
    expect(cargoRows(order)[0]).toMatchObject({ parts: [part('Ждёт приёмки', 8, 'warn')], since: on(20) })
  })

  it('по порядку строк файла; данные — из последней накладной, строки в накладных нет — со склада', () => {
    const [order] = cargoOrders([item({ rows: 3 })], [bill(12, 12, 'Alina', [line(1, 3, 'accepted', { name: 'Старое имя' })]), bill(13, 13, 'Alina', [line(1, 10, 'sent'), line(1, 3, 'sent', { boxCode: '15271-003' })])],
      [stock(1, 3, { name: 'Склад', article: 'S-3', atCargo: 1 }), stock(1, 2, { name: 'Кеды', article: 'S-2', sizes: '40-2', atCargo: 4 })])
    expect(cargoRows(order).map(({ sourceRow, article, name, sizes, boxCode }) => [sourceRow, article, name, sizes, boxCode])).toEqual([
      [2, 'S-2', 'Кеды', '40-2', ''], [3, 'A-13', 'Ботинки', '36-1', '15271-003'], [10, 'A-110', 'Ботинки', '36-1', ''],
    ])
  })
})

describe('cargoPath: путь заказа', () => {
  it('все шаги по порядку: числа — строк; дата ждущих — самая ранняя, остальных — самая поздняя', () => {
    const [order] = cargoOrders([item({ rows: 7 })], [
      bill(14, 21, 'Alina', [line(1, 1, 'sent')]), bill(13, 20, 'Alina', [line(1, 2, 'sent')]),
      bill(12, 10, 'Alina', [line(1, 3, 'accepted', { decidedAt: on(11) }), line(1, 4, 'accepted', { decidedAt: on(12) }), line(1, 5, 'accepted', { decidedAt: on(11) }), line(1, 6, 'accepted', { decidedAt: on(11) }), line(1, 7, 'rejected', { decidedAt: on(13) })]),
    ], [
      stock(1, 3, { atCargo: 8, returned }), stock(1, 4, { sent: 8, sentAt: on(16), sentSince: on(16) }),
      stock(1, 5, { accepted: 8, circulated: 8, sentAt: on(14), acceptedAt: on(15), circulatedAt: on(18) }),
      stock(1, 6, { accepted: 8, circulated: 8, handed: 8, sentAt: on(14), acceptedAt: on(17), circulatedAt: on(17), handedAt: on(19) }),
    ])
    expect(cargoPath(order)).toEqual([
      { label: 'Ждёт приёмки: 2', at: on(20), tone: 'warn' },
      { label: 'Принято вами: 4', at: on(12) },
      { label: 'Отклонено вами: 1', at: on(13), tone: 'error' },
      { label: 'Отправлено импортёру', at: on(16) },
      { label: 'Импортёр принял: 2', at: on(17) },
      { label: 'Импортёр вернул: 1', at: on(20), tone: 'error' },
      { label: 'Введено в оборот: 2', at: on(18) },
      { label: 'У клиента: 1', at: on(19) },
    ])
  })

  it('только случившиеся шаги; приняты все строки — «Принято вами» без числа; даты нет — null', () => {
    expect(cargoPath(cargoOrder(2, [line(1, 1, 'accepted'), line(1, 2, 'accepted')], [stock(1, 1, { atCargo: 8 }), stock(1, 2, { atCargo: 8 })]))).toEqual([{ label: 'Принято вами', at: null }])
    expect(cargoPath(cargoOrder(1, [line(1, 1, 'sent')]))).toEqual([{ label: 'Ждёт приёмки: 1', at: on(19), tone: 'warn' }])
  })

  it('отклонено: дата — только строк, оставшихся отклонёнными; отклонила система — без «вами»', () => {
    // Строку 2 отклонили позже строки 1, но её прислали снова и приняли: в «Отклонено» её уже нет.
    const [order] = cargoOrders([item({ rows: 2 })], [
      bill(11, 10, 'Alina', [line(1, 1, 'rejected', { decidedAt: on(11) })]), bill(12, 14, 'Alina', [line(1, 2, 'rejected', { decidedAt: on(15) })]),
      bill(13, 16, 'Alina', [line(1, 2, 'accepted', { decidedAt: on(17) })]),
    ], [stock(1, 2, { atCargo: 8 })])
    expect(cargoPath(order)).toEqual([{ label: 'Принято вами: 1', at: on(17) }, { label: 'Отклонено вами: 1', at: on(11), tone: 'error' }])
    expect(cargoPath(cargoOrder(1, [line(1, 1, 'rejected', { decidedAt: on(13), bySystem: true })]))).toEqual([{ label: 'Отклонено: 1', at: on(13), tone: 'error' }])
  })

  it('строка принята двумя накладными — одна строка', () => {
    const [order] = cargoOrders([item({ rows: 2 })], [bill(13, 13, 'Alina', [line(1, 1, 'accepted', { decidedAt: on(14) })]), bill(12, 12, 'Alina', [line(1, 1, 'accepted', { decidedAt: on(12) })])], [])
    expect(cargoPath(order)).toEqual([{ label: 'Принято вами: 1', at: on(14) }])
  })
})

describe('cargoGroups: группы и страницы', () => {
  // Заказы вперемешку: ждут 1 и 2, на складе 3–5, в пути 6, у импортёра — никого, у клиента 7 и 8, отклонён 9.
  const places: [number, CargoPlace][] = [[9, 'rejected'], [7, 'client'], [3, 'stock'], [1, 'take'], [6, 'way'], [4, 'stock'], [8, 'client'], [2, 'take'], [5, 'stock']]
  const orders = places.map(([id, place]) => placed(id, place))
  // Группа: место, заказов в ней, номер первой строки и строки на странице; свёрнутая — без номера и строк.
  const view = (closed: CargoPlace[], page: number, size: number) => {
    const { groups, ...rest } = cargoGroups(orders, new Set(closed), page, size)
    return { ...rest, groups: groups.map((group) => group.open ? [group.place, group.count, group.from, group.items.map((order) => order.fileId)] : [group.place, group.count, ...group.items]) }
  }

  it('порядок и заголовки — как в CARGO_PLACES; пустых групп нет; номера сквозные', () => {
    expect(cargoGroups(orders, new Set(), 1, 25).groups.map((group) => group.title)).toEqual(['Ждут приёмки', 'На складе — можно отправить импортёру', 'В пути к импортёру', 'У клиента', 'Отклонено'])
    expect(view([], 1, 25)).toEqual({ page: 1, pages: 1, total: 9, shown: 9, groups: [['take', 2, 1, [1, 2]], ['stock', 3, 3, [3, 4, 5]], ['way', 1, 6, [6]], ['client', 2, 7, [7, 8]], ['rejected', 1, 9, [9]]] })
    expect(cargoGroups([placed(1, 'importer')], new Set(), 1, 25).groups.map((group) => [group.place, group.title])).toEqual([['importer', 'У импортёра']])
  })

  it.each<[string, CargoPlace[], number, number, Partial<ReturnType<typeof view>>]>([
    ['первая страница: свёрнутых в конце ещё нет', ['client', 'rejected'], 1, 3, { page: 1, pages: 2, shown: 3, groups: [['take', 2, 1, [1, 2]], ['stock', 3, 3, [3]]] }],
    ['группа продолжается — заголовок повторяется, номера дальше; свёрнутые — после последней строки', ['client', 'rejected'], 2, 3,
      { page: 2, pages: 2, shown: 3, groups: [['stock', 3, 4, [4, 5]], ['way', 1, 6, [6]], ['client', 2], ['rejected', 1]] }],
    ['страница за краем — последняя', ['client', 'rejected'], 99, 3, { page: 2, pages: 2, shown: 3 }],
    ['свёрнутая посреди страницы: номера её строки не считают', ['stock'], 1, 3, { pages: 2, shown: 3, groups: [['take', 2, 1, [1, 2]], ['stock', 3], ['way', 1, 3, [6]]] }],
    ['свёрнутая на стыке страниц — на первой её нет', ['stock'], 1, 2, { pages: 3, shown: 2, groups: [['take', 2, 1, [1, 2]]] }],
    ['свёрнутая на стыке страниц — в начале второй', ['stock'], 2, 2, { pages: 3, shown: 2, groups: [['stock', 3], ['way', 1, 3, [6]], ['client', 2, 4, [7]]] }],
    ['строки ровно заняли страницу — свёрнутые на ней же, лишней страницы нет', ['way', 'client', 'rejected'], 1, 5,
      { page: 1, pages: 1, shown: 5, groups: [['take', 2, 1, [1, 2]], ['stock', 3, 3, [3, 4, 5]], ['way', 1], ['client', 2], ['rejected', 1]] }],
    ['свёрнуто всё — одна страница с заголовками', ['take', 'stock', 'way', 'client', 'rejected'], 1, 3, { page: 1, pages: 1, shown: 0, groups: [['take', 2], ['stock', 3], ['way', 1], ['client', 2], ['rejected', 1]] }],
  ])('%s', (_, closed, page, size, expected) => {
    expect(view(closed, page, size)).toMatchObject({ total: 9, ...expected })
  })

  it('cargoGroupPage — страница с заголовком группы: у раскрытой — с её первой строкой, у свёрнутой — где были бы её строки', () => {
    // По 2 строки: ждут 1–2 | склад 3–4 | склад 5 и в пути 6 | у клиента 7–8 | отклонён 9.
    expect((['take', 'stock', 'way', 'client', 'rejected'] as const).map((place) => cargoGroupPage(orders, new Set(), place, 2))).toEqual([1, 2, 3, 4, 5])
    expect(cargoGroupPage(orders, new Set<CargoPlace>(['stock']), 'stock', 2)).toBe(2)
    // Строки ровно заняли страницу, «У клиента» раскрыли внизу неё — группа начинается на следующей.
    expect(cargoGroupPage(orders, new Set<CargoPlace>(['way', 'rejected']), 'client', 5)).toBe(2)
    // Группы нет — последняя страница.
    expect(cargoGroupPage(orders, new Set(), 'importer', 2)).toBe(5)
  })

  it('заказов нет — одна пустая страница', () => {
    expect(cargoGroups([], new Set(), 1, 25)).toEqual({ page: 1, pages: 1, total: 0, shown: 0, groups: [] })
  })
})
