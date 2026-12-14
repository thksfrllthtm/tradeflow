import { describe, expect, it } from 'vitest'
import { selectedShipment, stockKey, stockMatches, toggleStock, wholeStock } from './markingStock'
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

  it('«Отправить всё» — все непустые строки целиком', () => {
    expect(wholeStock([row(1, 5, 500), row(1, 6, 0), row(2, 3, 300)])).toEqual({
      items: [{ fileId: 1, sourceRow: 5, count: 500 }, { fileId: 2, sourceRow: 3, count: 300 }], total: 800 })
  })

  it('поиск по наименованию и артикулу без учёта регистра', () => {
    const item = row(1, 5, 1, 'Кроссовки детские', 'NB-574')
    expect(stockMatches(item, 'детск')).toBe(true)
    expect(stockMatches(item, 'nb-5')).toBe(true)
    expect(stockMatches(item, 'сапоги')).toBe(false)
    expect(stockKey(item)).toBe('1:5')
  })
})
