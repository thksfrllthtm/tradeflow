import { describe, expect, it } from 'vitest'
import { GoodsItemInput } from '@/shared/types/goods'
import { rowsReady } from './importedRows'
import { emptyItem } from './rowActions'

const row = (sourceRow: number, extra: Partial<GoodsItemInput> = {}) => ({ ...emptyItem(`r-${sourceRow}`, '0.3'), sourceRow, ...extra })

describe('rowsReady', () => {
  it('без строк и с одними заготовками из файла проверять нечего', () => {
    expect(rowsReady([])).toBe(false)
    expect(rowsReady([row(1, { photoUrls: ['/api/photos/a.jpg'] }), row(2, { name: '  ' })])).toBe(false)
  })

  it('хватает одной строки с данными: только код или пустая, добавленная вручную', () => {
    expect(rowsReady([row(1), row(2, { code: '3926909709' })])).toBe(true)
    expect(rowsReady([row(0)])).toBe(true)
    expect(rowsReady([row(1), row(0, { sourceRow: undefined })])).toBe(true)
  })
})
