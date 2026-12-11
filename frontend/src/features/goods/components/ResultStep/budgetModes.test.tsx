import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GoodsCalculationResult, GoodsItemInput, SirParams } from '@/shared/types/goods'
import { BudgetDistributionState } from '../../hooks/useBudgetDistribution'
import { ResultStep } from './ResultStep'

const result = {
  usdKzt: '500',
  items: [{ code: '6403', pairs: '10', pricePerPair: '7.5', dutyKzt: '100.00', vatKzt: '160.00', feeKzt: '', antiDumpingKzt: '', errors: [], warnings: [], excluded: false, status: 'calculated' }],
  totals: { totalCount: 1, calculatedCount: 1, customsPaymentsKzt: '260.00', dutyKzt: '', antiDumpingKzt: '', vatKzt: '', feeKzt: '', customsValueKzt: '', totalCostUsd: '', totalDeliveryUsd: '' },
} as unknown as GoodsCalculationResult
const items = [{ id: 'a', code: '6403', name: 'Товар', pricePerPair: '', sourcePricePerPair: '' }] as unknown as GoodsItemInput[]
// Сохранённый подбор: итог, предупреждение и пояснение ИИ к цене строки 1.
const budget = {
  budget: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', gap: { min: 35, max: 45 }, priceDecimals: 2, running: null, evaluations: 0, lastMode: 'ai',
  summary: { status: 'ok', budget: 1000, total: 960, gap: 40, fixedRows: 0, evaluations: 3 }, warning: 'Ближайший подбор', notice: '', notes: { 0: 'Обычная цена обуви' }, explanations: [],
  setBudget: () => {}, setGapMin: () => {}, setGapMax: () => {}, setGapMode: () => {}, setPriceDecimals: () => {}, resetGap: () => {}, run: async () => {}, reset: () => {},
} as unknown as BudgetDistributionState

const render = (sir: SirParams, state: BudgetDistributionState = budget) => renderToStaticMarkup(<ResultStep allColumns={false} onAllColumns={() => {}} result={result} items={items} loading={false} activity="" storageNotice="" header={null}
  unsaved={false} saveDraft={() => {}} exportExcel={() => {}} onBackToReview={() => {}} onPriceChange={() => {}} onPriceBlur={() => {}} onItsAll={() => {}} onAntiDumpingChoice={() => {}} onChangeCode={() => {}}
  onToggleIncluded={() => {}} sir={sir} onSirChange={() => {}} previewSir={() => new Promise(() => {})} onRestoreInitial={() => {}} onUndoPrices={() => {}} canUndoPrices={false} budget={state} />)

describe('ResultStep: подбор под кассу в режимах ТС', () => {
  it('по инвойсу пояснение ИИ и предупреждение подбора видны', () => {
    const html = render({ customsValueMode: 'invoice' })
    expect(html).toContain('Цена оценена ИИ: Обычная цена обуви')
    expect(html).toContain('Ближайший подбор')
  })

  it('по ИТП, ИТС и СУР не показываются, а в смете остаются', () => {
    for (const customsValueMode of ['itp', 'its', 'sir'] as const) {
      const html = render({ customsValueMode })
      expect(html).not.toContain('Цена оценена ИИ')
      expect(html).not.toContain('Ближайший подбор')
    }
    expect(budget.notes).toEqual({ 0: 'Обычная цена обуви' })
    expect(render({ customsValueMode: 'invoice' })).toContain('Цена оценена ИИ: Обычная цена обуви')
  })
})

describe('ResultStep: точка у цены ИИ', () => {
  // Точки строк (role="img"); декоративная точка в пояснениях — aria-hidden, не в счёт.
  const dots = (html: string) => (html.match(/<span[^>]*class="ai-dot[^"]*"[^>]*>/g) ?? []).filter((tag) => tag.includes('role="img"'))

  it('цена, исправленная проверкой ИИ, — точка ai-dot--checked, в title заметка как есть', () => {
    const note = 'Проверка ИИ: было 70, ИИ поставил 20 — игрушки такого веса стоят дешевле'
    const found = dots(render({ customsValueMode: 'invoice' }, { ...budget, notes: { 0: note } }))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('class="ai-dot ai-dot--checked"')
    expect(found[0]).toContain('aria-label="Цена исправлена проверкой ИИ"')
    expect(found[0]).toContain(`title="${note}"`)
    expect(found[0]).not.toContain('Цена оценена ИИ')
  })

  it('обычная оценка ИИ — точка как раньше', () => {
    const found = dots(render({ customsValueMode: 'invoice' }))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('class="ai-dot"')
    expect(found[0]).not.toContain('ai-dot--checked')
    expect(found[0]).toContain('aria-label="Цена оценена ИИ"')
    expect(found[0]).toContain('title="Цена оценена ИИ: Обычная цена обуви"')
  })

  it('«Проверка ИИ» не в начале заметки — обычная точка', () => {
    const found = dots(render({ customsValueMode: 'invoice' }, { ...budget, notes: { 0: 'Обувь. Проверка ИИ: ок' } }))
    expect(found[0]).not.toContain('ai-dot--checked')
    expect(found[0]).toContain('title="Цена оценена ИИ: Обувь. Проверка ИИ: ок"')
  })
})
