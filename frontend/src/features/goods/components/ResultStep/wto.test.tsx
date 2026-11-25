import { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { formatMoney } from '@/shared/lib/formatDisplayNumber'
import { GoodsCalculationResult, SirParams } from '@/shared/types/goods'
import { ResultRow, ResultTable } from './ResultTable'
import { ResultSummary } from './ResultSummary'
import { SirControls } from './SirControls'
import { BudgetRunButton } from '../BudgetTool/BudgetTool'
import { BudgetDistributionState } from '../../hooks/useBudgetDistribution'

// Без DOM: переключатель рисуется кнопками, его onChange запоминается по подписи группы.
const segmented = new Map<string, (value: string) => void>()
vi.mock('@/shared/components/Segmented/Segmented', () => ({
  Segmented: ({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: ReactNode }[]; onChange: (value: string) => void }) => {
    segmented.set(label, onChange)
    return <>{options.map((option) => <button key={option.value} type="button" aria-checked={option.value === value}>{option.label}</button>)}</>
  },
}))

const MODE = 'Как считать таможенную стоимость'
const DUTY = 'Пошлина по ЕТТ или по ВТО'

describe('SirControls: пошлина ЕТТ | ВТО', () => {
  const render = (sir: SirParams, onChange: (patch: SirParams) => void = () => {}) =>
    renderToStaticMarkup(<SirControls sir={sir} sirRows={0} totalRows={1} netKg={0} disabled={false} onChange={onChange} />)

  it('вкладки «По ВТО» нет; по инвойсу — «Пошлина ЕТТ | ВТО», с ВТО полоса бирюзовая', () => {
    const ettHtml = render({ customsValueMode: 'invoice' })
    expect(ettHtml).not.toContain('По ВТО')
    expect(ettHtml).toContain('<span class="sir-field">Пошлина</span><button type="button" aria-checked="true">Обычный</button><button type="button" aria-checked="false">ВТО + ЕТТ</button>')
    expect(ettHtml).toContain('class="sir-bar"')
    const html = render({ customsValueMode: 'invoice', wto: true })
    expect(html).toContain('<button type="button" aria-checked="true">По инвойсу</button>')
    expect(html).toContain('<button type="button" aria-checked="true">ВТО + ЕТТ</button>')
    expect(html).toContain('class="sir-bar on wto"')
  })

  it('выбор ВТО → wto: true, ЕТТ → wto: false; другая вкладка wto не трогает', () => {
    const onChange = vi.fn()
    render({ customsValueMode: 'invoice' }, onChange)
    segmented.get(DUTY)?.('wto')
    expect(onChange).toHaveBeenLastCalledWith({ wto: true })
    segmented.get(DUTY)?.('ett')
    expect(onChange).toHaveBeenLastCalledWith({ wto: false })
    segmented.get(MODE)?.('sir')
    expect(onChange).toHaveBeenLastCalledWith({ customsValueMode: 'sir' })
  })

  it('по ИТП и по СУР переключателя нет, и при старом wto=true тоже', () => {
    for (const customsValueMode of ['itp', 'sir'] as const) {
      const html = render({ customsValueMode, wto: true })
      expect(html).not.toContain('Пошлина</span>')
      expect(html).not.toContain('>Обычный<')
      expect(html).toContain(`class="sir-bar on ${customsValueMode}"`)
    }
  })
})

describe('BudgetRunButton: пошлина по ВТО', () => {
  const budget = { gapMode: 'under', gap: { min: 35, max: 45 }, gapMin: '35', gapMax: '45', priceDecimals: 2, budget: '1000', running: null, evaluations: 0 } as unknown as BudgetDistributionState
  const render = (wto: boolean) => renderToStaticMarkup(<BudgetRunButton budget={budget} disabled={false} wto={wto} onRun={() => {}} onUndo={() => {}} canUndo={false} onRestore={() => {}} canRestore={false} />)

  it('подбор цен и стрелка неактивны, подсказка — переключить на ЕТТ', () => {
    const html = render(true)
    expect(html).toMatch(/<button title="Подбор цен — только по обычной пошлине: переключите на «Обычный»"[^>]*class="[^"]*budget-run"[^>]*disabled=""/)
    expect(html.match(/disabled=""/g)).toHaveLength(2)
    expect(render(false)).not.toContain('disabled=""')
  })
})

const snapshot = (percent: string) => ({ duty: { type: 'percentage', percent } })
const item = (dutyKzt: string, duty: string, wtoRate?: string) => ({ code: '6403', pairs: '10', dutyKzt, antiDumpingKzt: '', vatKzt: '160.00', feeKzt: '', errors: [], warnings: [], excluded: false, status: 'calculated', directorySnapshot: snapshot(duty), wtoRate })
const totals = (customsPaymentsKzt: string) => ({ totalCount: 2, calculatedCount: 2, customsPaymentsKzt, dutyKzt: '', antiDumpingKzt: '', vatKzt: '', feeKzt: '', customsValueKzt: '', totalCostUsd: '', totalDeliveryUsd: '' })
// С ВТО: строка 1 — ставка РК 5% (ЕТТ 10%), строка 2 — ставки РК нет, ЕТТ 8%.
const ett = { usdKzt: '500', items: [item('100.00', '10'), item('80.00', '8')], totals: totals('500.00') } as unknown as GoodsCalculationResult
const wtoResult = (withoutWto?: GoodsCalculationResult) => ({ usdKzt: '500', items: [item('50.00', '5', '5'), item('80.00', '8')], totals: totals('450.00'), withoutWto }) as unknown as GoodsCalculationResult

describe('ResultSummary: пошлина по ВТО', () => {
  const render = (result: GoodsCalculationResult) => renderToStaticMarkup(<ResultSummary result={result} calculating={false} delivery={false} sirInvoiceRows={null} invoiceTotal={null} onCompare={() => {}} tools={null} />)

  it('«К оплате» двумя частями: строки без ставки РК (ЕТТ) и со ставкой РК (ВТО), KZT и USD', () => {
    // Строка без ВТО: 80 + 160 = 240; со ставкой РК: 50 + 160 = 210; вместе — итог 450. Расчёт по ЕТТ (withoutWto) не нужен.
    const html = render(wtoResult())
    expect(html).toContain(`<tr title="Растаможка товаров без ставки РК по ВТО (по ЕТТ)"><th scope="row">ЕТТ</th><td>${formatMoney('240.00', 'KZT')}</td><td>${formatMoney('0.48', 'USD')}</td></tr>`)
    expect(html).toContain(`<tr title="Растаможка товаров со ставкой РК по ВТО"><th scope="row">ВТО</th><td>${formatMoney('210.00', 'KZT')}</td><td>${formatMoney('0.42', 'USD')}</td></tr>`)
    expect(render(wtoResult(ett))).toContain(formatMoney('240.00', 'KZT'))
  })

  it('ни у одной строки нет ставки ВТО (старый сервер) — строк ЕТТ/ВТО нет', () => {
    expect(render(ett)).not.toContain('rs-wto-sum')
  })
})

describe('ResultTable: пошлина по ВТО', () => {
  const render = (value: GoodsCalculationResult, sir: SirParams) => {
    const rows = value.items.map((row, index) => ({ item: row, index, state: 'ok', problems: [], names: { main: `Товар ${index + 1}`, sub: '' }, code: row.code, attention: false }) as ResultRow)
    return renderToStaticMarkup(<ResultTable result={value} items={[]} rows={rows} visible={rows} common={new Set()} allColumns={false} sir={sir} delivery={false} notCalculated={false}
      filtered={false} emptyText="" onShowAll={() => {}} selected={null} flashRow={null} loading={false} onRowClick={() => {}} priceOf={() => ''} priceInput={() => null}
      onAntiDumpingChoice={() => {}} wrapRef={{ current: null }} tableRef={{ current: null }} />)
  }

  it('строка со ставкой РК подсвечена, пошлина «ЕТТ → ВТО», колонка «К оплате по ЕТТ»', () => {
    const html = render(wtoResult(ett), { customsValueMode: 'invoice', wto: true })
    expect(html.match(/class="[^"]*rs-wto-row/g)).toHaveLength(1)
    expect(html).toMatch(/id="rs-row-0" class="[^"]*rs-wto-row/)
    expect(html).toContain('Пошлина, %')
    expect(html).toContain('<td class="rs-duty-rate">10% → 5%</td>')
    expect(html).toContain('<td class="rs-duty-rate">8%</td>')
    expect(html).toContain('К оплате по ЕТТ, KZT')
    expect(html).toMatch(/<td>260(,|\.)00<\/td>/)
    expect(html).toMatch(/<td>500(,|\.)00<\/td>/)
  })

  it('старый сервер — колонка ставки есть, без стрелки, подсветки и «К оплате по ЕТТ»', () => {
    const old = { usdKzt: '500', items: [item('100.00', '10'), item('80.00', '8')], totals: totals('500.00') } as unknown as GoodsCalculationResult
    const html = render(old, { customsValueMode: 'invoice', wto: true })
    expect(html).toContain('<td class="rs-duty-rate">10%</td>')
    expect(html).not.toContain('rs-wto-row')
    expect(html).not.toContain('по ЕТТ')
  })

  it('сохранённый выбор ВТО по ИТП и СУР не действует — колонки ставки нет', () => {
    for (const customsValueMode of ['itp', 'sir'] as const) expect(render(ett, { customsValueMode, wto: true })).not.toContain('Пошлина, %')
  })

  it('пошлина по ЕТТ — колонки ставки нет', () => {
    expect(render(ett, { customsValueMode: 'invoice' })).not.toContain('Пошлина, %')
  })
})
