import { describe, expect, it } from 'vitest'
import { ShipmentItem, StockRow } from '../shipmentsApi'
import { cargoLabel, codesText, fileMatches, filesText, itemCountText, missingText, rowsText, stockFiles, stockGroups, stockKey, stockTotals } from './stockModel'

const stockRow = (extra: Partial<StockRow> & Pick<StockRow, 'fileId' | 'sourceRow' | 'stock'>): StockRow =>
  ({ fileName: `файл ${extra.fileId}.xlsx`, fileCreatedAt: '', name: '', article: '', sizes: '', sent: 0, accepted: 0, ...extra })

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

  it('удалённый карго — «Имя (удалён)»', () => {
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: true })).toBe('Хоргос Карго (удалён)')
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: false })).toBe('Хоргос Карго')
  })
})

describe('приехало не всё: itemCountText и missingText', () => {
  const item = (extra: Partial<ShipmentItem>): ShipmentItem => ({ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 2, name: 'Кеды', article: '', sizes: '', count: 120, ...extra })

  it('приехало всё — просто число, пояснения нет', () => {
    for (const one of [item({}), item({ missing: 0, missingBoxes: [], note: 'Брак' })]) expect([itemCountText(one), missingText(one)]).toEqual(['120', ''])
  })

  it('недостача — «принято из отправленных», коробки и причина; коробки не известны — сколько кодов; без причины — без неё', () => {
    const boxes = item({ missing: 12, missingBoxes: ['15271-009', '15271-010'], note: ' Не приехала ' })
    expect([itemCountText(boxes), missingText(boxes)]).toEqual(['108 из 120', 'Приехало не всё: нет 15271-009, 15271-010. Причина: «Не приехала»'])
    expect(missingText(item({ missing: 21 }))).toBe('Приехало не всё: нет 21 кода.')
    expect(missingText(item({ missing: 12, missingBoxes: [] }))).toBe('Приехало не всё: нет 12 кодов.')
  })
})
