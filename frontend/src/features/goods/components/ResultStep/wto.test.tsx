import { isValidElement, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { GoodsCalculationResult } from '@/shared/types/goods'
import { ResultMenu } from './ResultMenu'
import { ResultRow, ResultTable } from './ResultTable'

// Без DOM: меню рисуется открытым на месте (без портала).
const close = vi.fn()
vi.mock('@/shared/components/Popover/Popover', () => ({
  usePopover: () => ({ anchor: { current: null }, open: true, setOpen: () => {}, toggle: () => {}, close }),
  Menu: ({ children }: { children: ReactNode }) => <>{children}</>,
  MenuItem: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}))

type Props = { children?: ReactNode; type?: string; onChange?: (event: unknown) => void }
function findWtoCheckbox(node: ReactNode): ReactElement<Props> | null {
  if (Array.isArray(node)) return node.map(findWtoCheckbox).find(Boolean) ?? null
  if (!isValidElement<Props>(node)) return null
  const children = ([] as ReactNode[]).concat(node.props.children)
  if (node.type === 'label' && children.includes('С ВТО (ставки РК)')) return children.find((child) => isValidElement<Props>(child) && child.props.type === 'checkbox') as ReactElement<Props>
  return findWtoCheckbox(node.props.children)
}

describe('ResultMenu: «С ВТО»', () => {
  const props = { loading: false, allColumns: false, onCompare: () => {}, onAllColumns: () => {} }

  it('показывает состояние галочки', () => {
    expect(renderToStaticMarkup(<ResultMenu {...props} wto onWto={() => {}} />)).toMatch(/<input type="checkbox" checked=""\/>С ВТО \(ставки РК\)/)
    expect(renderToStaticMarkup(<ResultMenu {...props} wto={false} onWto={() => {}} />)).toMatch(/<input type="checkbox"\/>С ВТО \(ставки РК\)/)
  })

  it('переключает и закрывает меню', () => {
    const onWto = vi.fn()
    findWtoCheckbox(ResultMenu({ ...props, wto: false, onWto }))?.props.onChange?.({ target: { checked: true } })
    expect(onWto).toHaveBeenCalledWith(true)
    expect(close).toHaveBeenCalled()
  })
})

describe('ResultTable: «К оплате без ВТО»', () => {
  const item = (dutyKzt: string, wtoRate?: string) => ({ code: '6403', pairs: '10', dutyKzt, antiDumpingKzt: '', vatKzt: '160.00', feeKzt: '', errors: [], warnings: [], excluded: false, wtoRate })
  const result = (withoutWto?: GoodsCalculationResult) => ({
    usdKzt: '500', items: [item('50.00', '5%'), item('100.00')],
    totals: { totalCount: 2, calculatedCount: 2, customsPaymentsKzt: '470.00', totalCostUsd: '', totalDeliveryUsd: '' },
    withoutWto,
  }) as unknown as GoodsCalculationResult
  const render = (value: GoodsCalculationResult) => {
    const rows = value.items.map((row, index) => ({ item: row, index, state: 'ok', problems: [], names: { main: `Товар ${index + 1}`, sub: '' }, code: row.code, attention: false }) as ResultRow)
    return renderToStaticMarkup(<ResultTable result={value} items={[]} rows={rows} visible={rows} common={new Set()} allColumns={false} sir={{}} delivery={false} notCalculated={false}
      filtered={false} emptyText="" onShowAll={() => {}} selected={null} flashRow={null} loading={false} onRowClick={() => {}} priceOf={() => ''} priceInput={() => null}
      onAntiDumpingChoice={() => {}} wrapRef={{ current: null }} tableRef={{ current: null }} />)
  }

  it('есть расчёт без ВТО — колонка с его суммами по строкам и пометка «ВТО» у строки со ставкой РК', () => {
    const plain = result()
    plain.items[0].dutyKzt = '150.00'
    plain.totals.customsPaymentsKzt = '570.00'
    const html = render(result(plain))
    expect(html).toContain('К оплате без ВТО, KZT')
    expect(html).toContain('title="Ставка РК по ВТО: 5%">ВТО</small>')
    expect(html.match(/ВТО<\/small>/g)).toHaveLength(1)
    expect(html).toMatch(/<td>310(,|\.)00<\/td>/)
    expect(html).toMatch(/<td>570(,|\.)00<\/td>/)
  })

  it('нет расчёта без ВТО (старый сервер) — колонки нет', () => {
    expect(render(result())).not.toContain('без ВТО')
  })
})
