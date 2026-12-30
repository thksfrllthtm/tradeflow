import { BUDGET_MAX_GAP, BUDGET_MIN_GAP } from '@/features/goods/lib/distributeBudget'
import { customsPaymentsUsd, parseCalculatorNumber } from '@/features/goods/lib/resultValues'
import { roundHalfUp } from '@/shared/lib/rounding'

export type CashRest = { cash: number; payments: number; rest: number; ok: boolean; label: 'в норме' | 'выше нормы' | 'ниже нормы' | 'перерасход' }

// Норма остатка, если в смете её нет: 35–45 USD.
export const DEFAULT_GAP = { min: String(BUDGET_MIN_GAP), max: String(BUDGET_MAX_GAP) }

// Остаток кассы = касса − растаможка в USD и его статус; null — касса не указана или итога нет. Сравнивается сумма до цента —
// та, что на экране.
export function cashRest(cashUsd: string, calculated: Parameters<typeof customsPaymentsUsd>[0], gapMin: string, gapMax: string): CashRest | null {
  const cash = parseCalculatorNumber(cashUsd)
  // Пустая сумма платежей — итог не посчитан (ставка не поддерживается), а не ноль.
  const payments = String(calculated.totals.customsPaymentsKzt ?? '').trim() ? customsPaymentsUsd(calculated) : null
  if (!cash || cash < 0 || payments === null) return null
  const rest = roundHalfUp(cash - payments, 2)
  const min = parseCalculatorNumber(gapMin || DEFAULT_GAP.min) ?? BUDGET_MIN_GAP
  const max = parseCalculatorNumber(gapMax || DEFAULT_GAP.max) ?? BUDGET_MAX_GAP
  const label = rest < 0 ? 'перерасход' : rest < min ? 'ниже нормы' : rest > max ? 'выше нормы' : 'в норме'
  return { cash, payments, rest, ok: label === 'в норме', label }
}
