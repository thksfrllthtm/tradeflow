import { describe, expect, it } from 'vitest'
import { CODE_PRICE_PER_KG_LIMIT, limitProductSpread, PRODUCT_PRICE_SPREAD, resolveWeights } from './budgetWeights'

describe('resolveWeights', () => {
  it('uses known prices as weights', () => {
    expect(resolveWeights([{ key: 'a', price: 2 }, { key: 'b', price: 5 }])).toEqual({ a: 2, b: 5 })
  })

  it('puts groups without a price on the price scale through the price per kg', () => {
    // a: 4 USD for 0.5 kg → 8 USD/kg; b has no price but weighs 0.25 kg → 2 USD.
    const weights = resolveWeights([{ key: 'a', price: 4, netPerUnit: 0.5 }, { key: 'b', netPerUnit: 0.25 }, { key: 'c' }])
    expect(weights.a).toBe(4)
    expect(weights.b).toBe(2)
    expect(weights.c).toBe(4)
  })

  it('falls back to the net weight of one unit, then to equal weights', () => {
    expect(resolveWeights([{ key: 'a', netPerUnit: 1.5 }, { key: 'b', netPerUnit: 0.5 }, { key: 'c' }])).toEqual({ a: 1.5, b: 0.5, c: 1 })
    expect(resolveWeights([{ key: 'a' }, { key: 'b', price: 0 }])).toEqual({ a: 1, b: 1 })
  })

  it('caps a price per kg far above the median of the code', () => {
    expect(CODE_PRICE_PER_KG_LIMIT).toBe(10)
    // Per kg: 2, 3, 500 → median 3, limit 3 × 10 = 30 USD/kg → c = 1 kg × 30.
    const weights = resolveWeights([
      { key: 'a', price: 2, netPerUnit: 1 },
      { key: 'b', price: 3, netPerUnit: 1 },
      { key: 'c', price: 500, netPerUnit: 1 },
    ])
    expect(weights).toEqual({ a: 2, b: 3, c: 30 })
  })

  it('does not raise a cheap price per kg', () => {
    const weights = resolveWeights([
      { key: 'a', price: 0.01, netPerUnit: 1 },
      { key: 'b', price: 3, netPerUnit: 1 },
      { key: 'c', price: 4, netPerUnit: 1 },
    ])
    expect(weights).toEqual({ a: 0.01, b: 3, c: 4 })
  })

  it('leaves a priced group without a net weight as is, however large', () => {
    const weights = resolveWeights([
      { key: 'a', price: 2, netPerUnit: 1 },
      { key: 'b', price: 3, netPerUnit: 1 },
      { key: 'c', price: 5000 },
    ])
    expect(weights).toEqual({ a: 2, b: 3, c: 5000 })
  })

  it('does not mutate the input groups', () => {
    const groups = [
      { key: 'a', price: 2, netPerUnit: 1 },
      { key: 'b', price: 3, netPerUnit: 1 },
      { key: 'c', price: 500, netPerUnit: 1 },
    ]
    const copy = structuredClone(groups)
    resolveWeights(groups)
    expect(groups).toEqual(copy)
  })
})

describe('limitProductSpread', () => {
  it('pulls an expensive outlier down to twice the median', () => {
    expect(PRODUCT_PRICE_SPREAD).toBe(2)
    // Median 11 → allowed [5.5, 22].
    expect(limitProductSpread([{ price: 10 }, { price: 11 }, { price: 100 }])).toEqual([10, 11, 22])
  })

  it('pulls a cheap outlier up to half the median', () => {
    // Median 10 → allowed [5, 20].
    expect(limitProductSpread([{ price: 1 }, { price: 10 }, { price: 11 }])).toEqual([5, 10, 11])
  })

  it('keeps the input order', () => {
    expect(limitProductSpread([{ price: 100 }, { price: 10 }, { price: 11 }])).toEqual([22, 10, 11])
  })

  it('takes the mean of the two middle values as the median for an even count', () => {
    // Median (4 + 6) / 2 = 5 → allowed [2.5, 10].
    expect(limitProductSpread([{ price: 2 }, { price: 4 }, { price: 6 }, { price: 100 }])).toEqual([2.5, 4, 6, 10])
  })

  it('compares prices per kg when every item has a net weight', () => {
    // Per kg: 10, 10, 300 → median 10, upper 20. The heavy item (100 USD for 10 kg) stays.
    expect(limitProductSpread([
      { price: 10, netPerUnit: 1 },
      { price: 100, netPerUnit: 10 },
      { price: 300, netPerUnit: 1 },
    ])).toEqual([10, 100, 20])
  })

  it('compares plain prices when any item lacks a net weight', () => {
    // By price: 10, 11, 100 → median 11, upper 22. Per kg the third would be 10 and stay.
    expect(limitProductSpread([
      { price: 10, netPerUnit: 1 },
      { price: 11, netPerUnit: null },
      { price: 100, netPerUnit: 10 },
    ])).toEqual([10, 11, 22])
    expect(limitProductSpread([
      { price: 10, netPerUnit: 1 },
      { price: 11, netPerUnit: 0 },
      { price: 100, netPerUnit: 10 },
    ])).toEqual([10, 11, 22])
  })

  it('leaves fewer than two items unchanged', () => {
    expect(limitProductSpread([])).toEqual([])
    expect(limitProductSpread([{ price: 1000 }])).toEqual([1000])
  })

  it('returns non-positive and NaN prices as is and leaves them out of the median', () => {
    // Median of 10, 11, 100 is 11 → upper 22; 0, -5 and NaN would shift it if counted.
    expect(limitProductSpread([{ price: 0 }, { price: -5 }, { price: Number.NaN }, { price: 10 }, { price: 11 }, { price: 100 }]))
      .toEqual([0, -5, Number.NaN, 10, 11, 22])
  })
})
