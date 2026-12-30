import { ReactNode } from 'react'
import { parseCalculatorNumber } from '@/features/goods/lib/resultValues'
import { formatMoney, formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { decimalText, moneyText } from '@/shared/lib/rounding'
import { GoodsCalculationResult } from '@/shared/types/goods'
import { CashRest, DEFAULT_GAP } from '../lib/cashRest'

type Props = {
  // Рассчитанная партия с ценами; null — цен ещё нет.
  result: GoodsCalculationResult | null
  usdKzt?: string
  rest: CashRest | null
  // Рассчитаны не все строки: остаток по такому итогу не показывается.
  incomplete?: boolean
  gapMin?: string
  gapMax?: string
  // Сверка с вагоном: расхождения списком (пустой — сходится) или пояснение, почему её нет.
  check: string[] | string
  fileWarnings?: string[]
  // Пояснения к подбору цен внизу колонки.
  children?: ReactNode
}

const money = (value: number) => formatRuNumber(moneyText(value))

function Line({ label, value, className }: { label: string; value: string; className?: string }) {
  return <div className={className}><dt>{label}</dt><dd>{value}</dd></div>
}

// Колонка «Итог партии»: остаток кассы, суммы, сверка с вагоном и пояснения к подбору цен.
export function BatchSummary({ result, usdKzt, rest, incomplete, gapMin = DEFAULT_GAP.min, gapMax = DEFAULT_GAP.max, check, fileWarnings = [], children }: Props) {
  const totals = result?.totals
  const norm = `${formatRuNumber(gapMin)}–${formatRuNumber(gapMax)}`
  return <aside className="card gl-side" aria-label="Итог партии">
    <section className={['gl-rest', rest && (rest.ok ? 'ok' : 'warn')].filter(Boolean).join(' ')} aria-label="Остаток кассы">
      <span>Остаток кассы</span>
      {rest ? <>
        <p><b>{money(rest.rest)}</b><i>USD</i><span className={rest.ok ? 'gl-tag ok' : 'gl-tag'}>{rest.ok ? `${rest.label} · ${norm}` : rest.label}</span></p>
        <span>касса {formatRuNumber(decimalText(rest.cash, 2))} − растаможка {money(rest.payments)}</span>
      </> : <>
        <p><b>—</b></p>
        <span>{incomplete ? 'итог неполный: рассчитаны не все строки' : result ? 'укажите кассу' : `появится после подбора цен; норма — ${norm} USD`}</span>
      </>}
    </section>
    <dl className="gl-sums">
      <Line className="total" label="К оплате" value={formatMoney(totals?.customsPaymentsKzt, 'KZT')} />
      <Line label="Пошлина" value={formatRuNumber(totals?.dutyKzt) || '—'} />
      {(parseCalculatorNumber(totals?.antiDumpingKzt) ?? 0) > 0 && <Line label="Антидемпинг" value={formatRuNumber(totals?.antiDumpingKzt)} />}
      <Line label="НДС" value={formatRuNumber(totals?.vatKzt) || '—'} />
      <Line label="Сбор" value={formatRuNumber(totals?.feeKzt) || '—'} />
      <Line className="cost" label="Сумма инвойса" value={formatMoney(totals?.totalCostUsd, 'USD')} />
      <Line label="Курс USD" value={formatRuNumber(usdKzt) || '—'} />
    </dl>
    <section className="gl-check" aria-label="Сверка с вагоном">
      <h2>Сверка с вагоном</h2>
      {typeof check === 'string' ? <p>{check}</p>
        : check.length === 0 ? <p className="ok">Расхождений нет</p>
        : <ul>{check.map((text, index) => <li key={index}>{text}</li>)}</ul>}
    </section>
    {fileWarnings.length > 0 && <section className="gl-check" aria-label="Замечания к файлу поставщика">
      <h2>Замечания к файлу поставщика</h2>
      <ul>{fileWarnings.map((text, index) => <li key={index}>{text}</li>)}</ul>
    </section>}
    {children && <div className="gl-steps">{children}</div>}
  </aside>
}
