import { describe, expect, it } from 'vitest'
import { inSeason } from './season'

describe('inSeason', () => {
  it('is on from 20 November to 14 January inclusive', () => {
    expect(inSeason(new Date(2026, 10, 19))).toBe(false)
    expect(inSeason(new Date(2026, 10, 20))).toBe(true)
    expect(inSeason(new Date(2026, 11, 31))).toBe(true)
    expect(inSeason(new Date(2027, 0, 1))).toBe(true)
    expect(inSeason(new Date(2027, 0, 14))).toBe(true)
    expect(inSeason(new Date(2027, 0, 15))).toBe(false)
    expect(inSeason(new Date(2026, 6, 1))).toBe(false)
  })
})
