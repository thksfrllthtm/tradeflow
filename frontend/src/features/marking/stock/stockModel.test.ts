import { describe, expect, it } from 'vitest'
import { Shipment, ShipmentItem, StockRow } from '../shipmentsApi'
import { cargoLabel, codesText, fileMatches, filesText, rejectedState, returnedText, rowsText, shipmentFiles, stockFiles, stockGroups, stockKey, stockTotals } from './stockModel'

const stockRow = (extra: Partial<StockRow> & Pick<StockRow, 'fileId' | 'sourceRow' | 'stock'>): StockRow =>
  ({ fileName: `файл ${extra.fileId}.xlsx`, fileCreatedAt: '', name: '', article: '', sizes: '', sent: 0, accepted: 0, ...extra })

const item = (fileId: number, sourceRow: number, count: number): ShipmentItem =>
  ({ fileId, fileName: `файл ${fileId}.xlsx`, sourceRow, name: '', article: '', sizes: '', count })

const shipment = (id: number, status: Shipment['status'], items: ShipmentItem[], createdAt: string, decidedAt: string | null = null, extra: Partial<Shipment> = {}): Shipment => ({
  id, status, note: '', clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName: 'Урумчи Логистик', codeCount: items.reduce((sum, one) => sum + one.count, 0),
  createdAt, decidedAt, items, rejectedBySystem: false, cargoDeleted: false, ...extra,
})

describe('stockFiles и stockTotals', () => {
  const rows = [
    stockRow({ fileId: 1, sourceRow: 5, fileCreatedAt: '2026-12-01T10:00:00Z', stock: 500, sent: 200, accepted: 100 }),
    stockRow({ fileId: 2, sourceRow: 3, fileCreatedAt: '2026-12-10T10:00:00Z', stock: 300 }),
    stockRow({ fileId: 1, sourceRow: 7, fileCreatedAt: '2026-12-01T10:00:00Z', stock: 40 }),
    stockRow({ fileId: 9, sourceRow: 2, stock: 0, accepted: 20 }),
    stockRow({ fileId: 3, sourceRow: 1, fileCreatedAt: '2026-12-05T10:00:00Z', stock: 0, sent: 10 }),
  ]

  it('файлы складываются из строк, новые сверху, без даты — внизу; суммы по трём остановкам', () => {
    const files = stockFiles(rows)
    expect(files.map((file) => [file.fileId, file.rows.map((row) => row.sourceRow), file.stock, file.sent, file.accepted]))
      .toEqual([[2, [3], 300, 0, 0], [3, [1], 0, 10, 0], [1, [5, 7], 540, 200, 100], [9, [2], 0, 0, 20]])
  })

  it('итоги — по всем файлам', () => {
    expect(stockTotals(stockFiles(rows))).toEqual({ stock: 840, sent: 210, accepted: 120 })
    expect(stockTotals([])).toEqual({ stock: 0, sent: 0, accepted: 0 })
  })

  it('группы: «можно отправить» — на складе > 0, «отправлено полностью» — 0; порядок сохраняется', () => {
    const groups = stockGroups(stockFiles(rows))
    expect(groups.ready.map((file) => file.fileId)).toEqual([2, 1])
    expect(groups.done.map((file) => file.fileId)).toEqual([3, 9])
  })

  it('поиск по имени файла без учёта регистра', () => {
    const [file] = stockFiles([stockRow({ fileId: 1, sourceRow: 1, fileName: 'Обувь ОСЕНЬ.xlsx', stock: 1 })])
    expect([fileMatches(file, 'осень'), fileMatches(file, '  ОБУВЬ '), fileMatches(file, ''), fileMatches(file, 'весна')]).toEqual([true, true, true, false])
  })

  it('ключ строки — «fileId:sourceRow»', () => {
    expect(stockKey({ fileId: 4, sourceRow: 12 })).toBe('4:12')
  })
})

describe('подписи с окончаниями', () => {
  it.each([[0, '0 кодов', '0 файлов', '0 строк'], [1, '1 код', '1 файл', '1 строка'], [2, '2 кода', '2 файла', '2 строки'], [5, '5 кодов', '5 файлов', '5 строк'],
    [11, '11 кодов', '11 файлов', '11 строк'], [12, '12 кодов', '12 файлов', '12 строк'], [14, '14 кодов', '14 файлов', '14 строк'],
    [21, '21 код', '21 файл', '21 строка'], [111, '111 кодов', '111 файлов', '111 строк'], [1234, '1 234 кода', '1 234 файла', '1 234 строки']])('%i', (count, codes, files, rows) => {
    expect([codesText(count), filesText(count), rowsText(count)]).toEqual([codes, files, rows])
  })

  it('«вернулся» / «вернулись»', () => {
    expect([returnedText(1), returnedText(2), returnedText(5), returnedText(21), returnedText(64)]).toEqual(['1 код вернулся', '2 кода вернулись', '5 кодов вернулись', '21 код вернулся', '64 кода вернулись'])
  })

  it('удалённый карго — «Имя (удалён)»', () => {
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: true })).toBe('Хоргос Карго (удалён)')
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: false })).toBe('Хоргос Карго')
  })

  it('состав передачи: один файл — его имя, несколько — «2 файла», пусто — ничего', () => {
    expect(shipmentFiles(shipment(1, 'sent', [item(1, 1, 5), item(1, 2, 5)], '2026-12-01T10:00:00Z'))).toBe('файл 1.xlsx')
    expect(shipmentFiles(shipment(1, 'sent', [item(1, 1, 5), item(2, 2, 5), item(1, 3, 1)], '2026-12-01T10:00:00Z'))).toBe('2 файла')
    expect(shipmentFiles(shipment(1, 'sent', [], '2026-12-01T10:00:00Z'))).toBe('')
  })
})

describe('rejectedState: вернулись после отказа', () => {
  // Отказ R: отправлена 10-го, отклонена 12-го; строка 1:5 снова на складе.
  const rows = [stockRow({ fileId: 1, sourceRow: 5, stock: 64 }), stockRow({ fileId: 1, sourceRow: 6, stock: 30 }), stockRow({ fileId: 2, sourceRow: 1, stock: 0 })]
  const rejectedR = shipment(1, 'rejected', [item(1, 5, 64)], '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z', { note: 'Не тот рейс' })

  it('отказ без повторной отправки — ждёт действия: коды и набор «Отправить снова», пометка у файла', () => {
    const state = rejectedState([rejectedR], rows)
    expect(state.pending.map((notice) => [notice.shipment.id, notice.codes, notice.items])).toEqual([[1, 64, [{ fileId: 1, sourceRow: 5, count: 64 }]]])
    expect([...state.returned]).toEqual([[1, 64]])
  })

  it('передача, созданная между отправкой и отказом, баннер не скрывает; созданная после отказа — скрывает', () => {
    const between = shipment(2, 'sent', [item(1, 5, 1)], '2026-12-11T10:00:00Z')
    expect(rejectedState([between, rejectedR], rows).pending.map((notice) => notice.shipment.id)).toEqual([1])

    const after = shipment(3, 'accepted', [item(1, 5, 1)], '2026-12-13T10:00:00Z', '2026-12-13T12:00:00Z')
    const state = rejectedState([after, between, rejectedR], rows)
    expect(state.pending).toEqual([])
    expect(state.returned.size).toBe(0)
  })

  it('поздняя передача другой строки баннер не скрывает', () => {
    const other = shipment(3, 'sent', [item(1, 6, 10)], '2026-12-13T10:00:00Z')
    expect(rejectedState([other, rejectedR], rows).pending.map((notice) => notice.codes)).toEqual([64])
  })

  it('одна строка в двух отклонённых передачах — количества складываются, но не больше остатка', () => {
    // Обе отправлены до обоих отказов: 40 + 50 = 90 > остатка 64.
    const first = shipment(1, 'rejected', [item(1, 5, 40)], '2026-12-08T10:00:00Z', '2026-12-12T10:00:00Z')
    const second = shipment(2, 'rejected', [item(1, 5, 50), item(1, 6, 20)], '2026-12-09T10:00:00Z', '2026-12-13T10:00:00Z')
    const state = rejectedState([second, first], rows)
    expect(state.pending.map((notice) => [notice.shipment.id, notice.codes])).toEqual([[2, 70], [1, 40]])
    expect(state.returned.get(1)).toBe(64 + 20)

    const small = rejectedState([second, first], [stockRow({ fileId: 1, sourceRow: 5, stock: 100 }), stockRow({ fileId: 1, sourceRow: 6, stock: 5 })])
    expect(small.returned.get(1)).toBe(90 + 5)
    expect(small.pending.map((notice) => notice.codes)).toEqual([50 + 5, 40])
  })

  it('строка без остатка (или исчезнувшая со склада) не считается; отказ без таких позиций не ждёт действия', () => {
    const gone = shipment(4, 'rejected', [item(2, 1, 10), item(5, 5, 10)], '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z')
    expect(rejectedState([gone], rows)).toEqual({ pending: [], returned: new Map() })

    const mixed = shipment(5, 'rejected', [item(2, 1, 10), item(1, 6, 10)], '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z')
    const state = rejectedState([mixed], rows)
    expect(state.pending.map((notice) => [notice.codes, notice.items])).toEqual([[10, [{ fileId: 1, sourceRow: 6, count: 10 }]]])
  })

  it('принятые и ждущие передачи не дают баннера', () => {
    const sent = shipment(1, 'sent', [item(1, 5, 10)], '2026-12-10T10:00:00Z')
    const accepted = shipment(2, 'accepted', [item(1, 6, 10)], '2026-12-10T10:00:00Z', '2026-12-11T10:00:00Z')
    expect(rejectedState([sent, accepted], rows).pending).toEqual([])
  })

  it('несколько ждущих — первой самая свежая по времени отказа, а не по времени отправки', () => {
    const early = shipment(1, 'rejected', [item(1, 5, 10)], '2026-12-01T10:00:00Z', '2026-12-14T10:00:00Z')
    const late = shipment(2, 'rejected', [item(1, 6, 10)], '2026-12-05T10:00:00Z', '2026-12-06T10:00:00Z')
    const third = shipment(3, 'rejected', [item(1, 5, 5)], '2026-12-02T10:00:00Z', '2026-12-03T10:00:00Z')
    expect(rejectedState([late, third, early], rows).pending.map((notice) => notice.shipment.id)).toEqual([1, 2, 3])
  })

  it('«Отправить снова» — позиции, ещё не отправленные снова, каждая min(count, stock)', () => {
    const big = shipment(1, 'rejected', [item(1, 5, 100), item(1, 6, 10), item(2, 1, 7)], '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z')
    const resent = shipment(2, 'sent', [item(1, 6, 3)], '2026-12-13T10:00:00Z')
    const [notice] = rejectedState([resent, big], rows).pending
    expect([notice.codes, notice.items]).toEqual([64, [{ fileId: 1, sourceRow: 5, count: 64 }]])
  })
})
