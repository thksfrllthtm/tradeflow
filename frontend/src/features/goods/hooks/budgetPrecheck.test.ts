import { describe, expect, it } from 'vitest'
import { GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { precheckProblem, productKeys } from './useBudgetDistribution'

const row = (pricePerPair: string, error?: string) => ({
  result: { pairs: '10', pricePerPair, status: error ? 'error' : 'calculated', errors: error ? [error] : [] },
  item: { pricePerPair } as GoodsItemInput,
}) as unknown as Parameters<typeof precheckProblem>[0][number]

// Пробный расчёт: строка с ошибкой не считается, итог неполный.
const preview = (failing: number[]) => async (items: GoodsItemInput[]) => ({
  usdKzt: '500',
  totals: { customsPaymentsKzt: '1000', calculatedCount: items.length - failing.length, totalCount: items.length },
  items: items.map((item, index) => ({ pricePerPair: item.pricePerPair, status: failing.includes(index) ? 'error' : 'calculated', errors: failing.includes(index) ? ['Антидемпинг: выберите вариант'] : [] })),
}) as unknown as GoodsCalculationResult

describe('precheckProblem', () => {
  it('до ИИ находит ошибку строки и не зависит от того, что цен ещё нет', async () => {
    const seen: string[][] = []
    const problem = await precheckProblem([row(''), row('')], async (items) => { seen.push(items.map((item) => item.pricePerPair)); return preview([1])(items) })
    expect(problem).toContain('№ 2 — Антидемпинг: выберите вариант')
    // Строкам без цены — временная цена, чтобы ошибка «нет цены» не мешала найти настоящие.
    expect(seen).toEqual([['1', '1']])
  })

  it('без ошибок — пусто, своя цена строки не меняется', async () => {
    const seen: string[][] = []
    expect(await precheckProblem([row('2.5'), row('')], async (items) => { seen.push(items.map((item) => item.pricePerPair)); return preview([])(items) })).toBe('')
    expect(seen).toEqual([['2.5', '1']])
  })
})

describe('productKeys', () => {
  const goods = (name: string, pairs: string, netKg: string) => ({
    result: { code: '4202', pairs, netKg },
    item: { name } as GoodsItemInput,
  }) as unknown as Parameters<typeof productKeys>[0][number]

  it('одно название и код, вес единицы отличается больше чем на 4 % — разные товары', () => {
    const keys = productKeys([
      goods('Сумка', '10', '5'), // 0,5 кг
      goods('Сумка', '10', '5.2'), // 0,52 кг: +4 % — тот же товар
      goods('Сумка', '10', '8'), // 0,8 кг — другой
      goods('Сумка', '10', ''), // без веса — к первому
      goods('Ремень', '10', '8'),
    ])
    expect(keys[1]).toBe(keys[0])
    expect(keys[3]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
    expect(new Set(keys).size).toBe(3)
  })
})
