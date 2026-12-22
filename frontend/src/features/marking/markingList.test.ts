import { describe, expect, it } from 'vitest'
import { CargoStockRow } from './importerShipmentsApi'
import { MarkingFileSummary, MarkingRow } from './markingApi'
import { CARGO_STAGE_TITLES, cargoAction, cargoMatches, cargoOrders, cargoStageDetails, cargoStages, cargoState, inCargoTab, orderAttention, orderBadge, orderCounts, orderInScope, orderMatches, orderStages, orderStatus, pageOrder, scopeCounts, stageDetails, waitingRows } from './markingList'
import { Shipment, ShipmentItem } from './shipmentsApi'

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, waiting: Math.max(0, (extra.rows ?? 10) - (extra.ready ?? 10)), ask: 0, checked: false, remarks: 0,
  checkedRows: 0, sent: 0, processing: 0, received: 0, rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina', clientId: 3, clientName: 'Alina',
  createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z', aiSkipped: false, shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, importerId: null, importerName: '', free: false, ...extra,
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

  it('сводка вперемешку: свои — по-старому, чужие — без «Нужно действие» и «ждут ответа»', () => {
    const items = [item({ ready: 7 }), item({ ready: 4, createdBy: 8 }), item({ received: 9, rejected: 1, createdBy: 8 })]
    expect(orderCounts(items, (order) => order.createdBy !== 7)).toEqual({ all: 3, action: 1, done: 1, moderation: 0, work: 1, waiting: 3 })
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

  it('держит коды заказа, который ведёт не он (и свободного), — тоже «Мои»', () => {
    const held = [item({ createdBy: 3, importerId: 9, holdsCodes: true }), item({ createdBy: 3, free: true, holdsCodes: true })]
    expect(held.map((order) => orderInScope(order, 'mine', 8))).toEqual([true, true])
    expect(scopeCounts([...orders, ...held], 8)).toEqual({ mine: 4, free: 2, all: 7 })
  })

  it('счётчики списков', () => {
    expect(scopeCounts(orders, 8)).toEqual({ mine: 2, free: 1, all: 5 })
    expect(scopeCounts([], 8)).toEqual({ mine: 0, free: 0, all: 0 })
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
    expect([cargoState(order, 'all').label, cargoState(order, 'send').label]).toEqual(['Ждёт приёмки: 1', 'Вернул импортёр: 1'])
    expect(cargoState(order, 'gone').label).toBe('У импортёра: 1')
    expect((['take', 'send', 'gone', 'rejected', 'all'] as const).map((tab) => [inCargoTab(order, tab), cargoAction(order, tab)]))
      .toEqual([[true, 'take'], [true, 'send'], [true, null], [false, null], [true, 'take']])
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
