import { describe, expect, it } from 'vitest'
import { cashRest } from './cashRest'

const paid = (customsPaymentsKzt: string) => ({ usdKzt: '500', totals: { customsPaymentsKzt } })

describe('cashRest', () => {
  // Касса 1000 USD, курс 500: остаток = 1000 − к оплате / 500.
  it.each([
    ['482500', 35, 'в норме'], ['477500', 45, 'в норме'], ['477490', 45.02, 'выше нормы'], ['482510', 34.98, 'ниже нормы'],
    ['500000', 0, 'ниже нормы'], ['500010', -0.02, 'перерасход'],
    // До цента — 35,00: норма.
    ['482501', 35, 'в норме'],
  ])('к оплате %s KZT — остаток %d, %s', (kzt, rest, label) => {
    expect(cashRest('1000', paid(kzt), '', '')).toMatchObject({ rest, label, ok: label === 'в норме' })
  })

  it('итог не посчитан (пустая сумма платежей) — остатка нет, а не «вся касса»', () => {
    expect(cashRest('1000', paid(''), '', '')).toBeNull()
  })

  it('своя норма сметы; без кассы или курса остатка нет', () => {
    expect(cashRest('1000', paid('495000'), '5', '15')?.label).toBe('в норме')
    expect(cashRest('', paid('482500'), '', '')).toBeNull()
    expect(cashRest('1000', { usdKzt: '', totals: { customsPaymentsKzt: '482500' } }, '', '')).toBeNull()
  })
})
