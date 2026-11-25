import { describe, expect, it } from 'vitest'
import { wtoActive } from './customsMode'

describe('wtoActive', () => {
  it('«ВТО+ЕТТ» действует только по инвойсу (режим не задан, пустой или invoice)', () => {
    expect(wtoActive({ wto: true })).toBe(true)
    expect(wtoActive({ wto: true, customsValueMode: 'invoice' })).toBe(true)
    expect(wtoActive({ wto: true, customsValueMode: '' as never })).toBe(true)
    for (const customsValueMode of ['itp', 'its', 'sir'] as const) expect(wtoActive({ wto: true, customsValueMode })).toBe(false)
    expect(wtoActive({ customsValueMode: 'invoice' })).toBe(false)
  })
})
