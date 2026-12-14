import { describe, expect, it } from 'vitest'
import { pickAllStock, selectedShipment, stockFiles, stockKey, stockMatches, toggleStock, wholeStock } from './markingStock'
import { StockRow } from './shipmentsApi'

const row = (fileId: number, sourceRow: number, stock: number, name = 'Кроссовки', article = 'A-1'): StockRow =>
  ({ fileId, fileName: 'заказ.xlsx', fileCreatedAt: '', sourceRow, name, article, sizes: '36-41', stock, sent: 0, accepted: 0 })

describe('склад: выбор строк', () => {
  it('галочка ставит весь остаток, повторно — снимает; пустую строку не выбрать', () => {
    const full = row(1, 5, 500)
    const picked = toggleStock({}, full)
    expect(picked).toEqual({ '1:5': '500' })
    expect(toggleStock(picked, full)).toEqual({})
    expect(toggleStock({}, row(1, 6, 0))).toEqual({})
  })

  it('отправка выбранного: позиции с количеством и сумма; неверное количество — отправлять нельзя', () => {
    const rows = [row(1, 5, 500), row(2, 3, 200), row(2, 4, 100)]
    expect(selectedShipment(rows, { '1:5': '300', '2:3': '200' })).toEqual({
      items: [{ fileId: 1, sourceRow: 5, count: 300 }, { fileId: 2, sourceRow: 3, count: 200 }], total: 500, ok: true })
    for (const count of ['0', '501', '', '2.5', '-1']) expect(selectedShipment(rows, { '1:5': count }).ok).toBe(false)
    expect(selectedShipment(rows, {}).ok).toBe(false)
  })

  it('отправка целиком — все непустые строки с остатком', () => {
    expect(wholeStock([row(1, 5, 500), row(1, 6, 0), row(2, 3, 300)])).toEqual({
      items: [{ fileId: 1, sourceRow: 5, count: 500 }, { fileId: 2, sourceRow: 3, count: 300 }], total: 800 })
  })

  it('«выбрать все»: непустые строки — весь остаток, выбранные сохраняют количество, пустые не выбираются; снять — только эти строки', () => {
    const rows = [row(1, 5, 500), row(1, 6, 0), row(1, 7, 40)]
    const picked = pickAllStock({ '1:5': '10', '2:3': '7' }, rows, true)
    expect(picked).toEqual({ '1:5': '10', '1:7': '40', '2:3': '7' })
    expect(pickAllStock(picked, rows, false)).toEqual({ '2:3': '7' })
  })

  it('файлы склада: по fileId в порядке прихода, суммы по строкам', () => {
    const rows = [
      { ...row(2, 3, 300), fileName: 'новый.xlsx', sent: 5, accepted: 1 },
      { ...row(1, 5, 500), fileName: 'старый.xlsx' },
      { ...row(2, 4, 0), fileName: 'новый.xlsx', sent: 50, accepted: 250 },
    ]
    const files = stockFiles(rows)
    expect(files.map((file) => [file.fileId, file.fileName, file.stock, file.sent, file.accepted, file.rows.length])).toEqual([
      [2, 'новый.xlsx', 300, 55, 251, 2], [1, 'старый.xlsx', 500, 0, 0, 1]])
    expect(stockFiles([])).toEqual([])
  })

  it('поиск по наименованию и артикулу без учёта регистра', () => {
    const item = row(1, 5, 1, 'Кроссовки детские', 'NB-574')
    expect(stockMatches(item, 'детск')).toBe(true)
    expect(stockMatches(item, 'nb-5')).toBe(true)
    expect(stockMatches(item, 'сапоги')).toBe(false)
    expect(stockKey(item)).toBe('1:5')
  })
})
