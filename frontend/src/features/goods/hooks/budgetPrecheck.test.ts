import { describe, expect, it } from 'vitest'
import { GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { precheckProblem, productKeys, weightPrices } from './useBudgetDistribution'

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

  const branded = (name: string, brand: string, model: string, netKg: string, productDirectoryId?: number) => ({
    result: { code: '8413', pairs: '10', netKg },
    item: { name, brand, model, productDirectoryId } as GoodsItemInput,
  }) as unknown as Parameters<typeof productKeys>[0][number]

  it('марка и модель дополняют название и карточку, вес при них не делит', () => {
    const keys = productKeys([
      branded('Насос', 'CNP', 'CDL4', '50', 7),
      branded('Насос', 'CNP', 'CDL8', '50', 7), // та же карточка и вес, другая модель — другой товар
      branded('Насос', 'cnp', ' CDL4 ', '90', 7), // та же модель, другой вес — тот же товар
      branded('Насос', 'Grundfos', '', '50'), // только марка
      branded('Насос', 'Wilo', '', '50'), // другая марка — другой товар
      branded('Шланг', 'Wilo', '', '5'), // та же марка, другое название — другой товар
      branded('Насос', '', '', '50'), // без марки и модели — как раньше
      branded('Насос', '', '', '90'), // вес отличается — другой товар, как раньше
    ])
    expect(keys[2]).toBe(keys[0])
    expect(new Set(keys).size).toBe(7)
  })
})

describe('weightPrices', () => {
  const branded = (brand: string, model: string, pairs: string, netKg: string) => ({
    result: { code: '8413', pairs, netKg },
    item: { name: 'Насос', brand, model } as GoodsItemInput,
  }) as unknown as Parameters<typeof productKeys>[0][number]

  it('у кода с марками или моделями цена товара — вес нетто единицы', () => {
    const rows = [branded('CNP', 'CDL4', '10', '50'), branded('CNP', 'CDL8', '5', '40'), branded('CNP', 'CDL8', '5', '40')]
    const keys = productKeys(rows)
    expect(weightPrices(rows, keys)).toEqual({ [keys[0]]: 5, [keys[1]]: 8 })
  })

  it('без марок и моделей — пусто: у всех строк кода одна цена, как раньше', () => {
    const rows = [branded('', '', '10', '50'), branded('', '', '10', '90')]
    expect(weightPrices(rows, productKeys(rows))).toEqual({})
  })
})
