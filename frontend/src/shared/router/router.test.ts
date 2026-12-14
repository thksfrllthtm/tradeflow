import { describe, expect, it } from 'vitest'
import { parseRoute, paths } from './router'

describe('router: склад клиента', () => {
  it('адрес истории передач: без параметров, с передачей, с фильтром «Отклонено»', () => {
    expect(paths.markingStockTransfers()).toBe('/marking/stock/transfers')
    expect(paths.markingStockTransfers({ id: 12 })).toBe('/marking/stock/transfers?id=12')
    expect(paths.markingStockTransfers({ status: 'rejected' })).toBe('/marking/stock/transfers?status=rejected')
  })

  it('разбор: склад, файл склада, история передач', () => {
    expect(parseRoute('/marking/stock')).toEqual({ page: 'markingStock', fileId: null })
    expect(parseRoute('/marking/stock/7')).toEqual({ page: 'markingStock', fileId: 7 })
    expect(parseRoute('/marking/stock/transfers')).toEqual({ page: 'markingStockTransfers' })
    expect(parseRoute('/marking/stock/transfers/')).toEqual({ page: 'markingStockTransfers' })
    expect(parseRoute('/marking/stock/transfers/3')).toBeNull()
  })
})
