import { ReactNode } from 'react'
import { formatMoney } from '@/shared/lib/formatDisplayNumber'
import { formatRuDate } from '@/shared/lib/dates'
import { moneyText } from '@/shared/lib/rounding'
import { GoodsCalculationResult } from '@/shared/types/goods'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { calculatedRows, customsPaymentsUsd, displayNumber, hasAntiDumping, parseCalculatorNumber, rowPaymentKzt } from '../../lib/resultValues'
import './ResultSummary.css'

type SummaryProps = {
  result: GoodsCalculationResult
  calculating: boolean
  delivery: boolean
  // По СУР: строки без индикатора (по инвойсу) и итог того же расчёта по инвойсу — для «Разницы с инвойсом»;
  // null — режим «По инвойсу».
  sirInvoiceRows: number | null
  invoiceTotal: string | null
  onCompare: () => void
  // «Таможенная стоимость [По инвойсу | По СУР]», условия СУР или, по инвойсу, касса и подбор цен.
  footer?: ReactNode
  // Что мешает расчёту (CalculationErrors) — отдельной полосой во всю ширину карточки, между итогами и «Таможенной
  // стоимостью»; есть проблемы — в подписи «К оплате» нет «без N из M строк». Нет — полосы нет.
  problems?: ReactNode
  // Справа: сохранение, экспорт и меню «⋯».
  tools: ReactNode
}

// Полоса итогов: «К оплате» (таможенная стоимость, доставка и курс — в подсказке при наведении), слагаемые,
// «Таможенная стоимость» с кассой (footer) и инструменты. Итоги и инструменты — первой строкой, под ними полоса
// проблем (если есть), footer — всегда последней, при любом режиме ТС и ширине: полоса ТС не прыгает (ResultSummary.css). Пока идёт пересчёт, итог приглушён и помечен «пересчёт…».
// Не посчитано — «—», а не ноль: ни одна строка не рассчитана — пошлина, НДС и итог не известны.
export function ResultSummary({ result, calculating, delivery, sirInvoiceRows, invoiceTotal, onCompare, tools, footer, problems }: SummaryProps) {
  const calculated = calculatedRows(result)
  const none = calculated === 0
  const notCalculated = none || !String(result.totals.customsPaymentsKzt ?? '').trim()
  const missing = notCalculated ? 0 : result.totals.totalCount - calculated
  // Разница с расчётом по инвойсу — в тиынах, без ошибок двоичной записи.
  const sirTotal = parseCalculatorNumber(result.totals.customsPaymentsKzt)
  const invoice = invoiceTotal ? parseCalculatorNumber(invoiceTotal) : null
  const diff = sirInvoiceRows !== null && !notCalculated && sirTotal !== null && invoice !== null ? Math.round(sirTotal * 100) - Math.round(invoice * 100) : null
  const usd = notCalculated ? null : customsPaymentsUsd(result)
  const known = (value: string) => none ? '' : value
  // Слагаемые растаможки — как на бэкенде: пошлина + антидемпинг + НДС + сбор. Сбор считается и без строк.
  // Ни одна строка не рассчитана — пошлины, антидемпинга и НДС нет: прочерки не показываем, только сбор.
  const parts = [
    ...(none ? [] : [{ label: 'Пошлина', value: result.totals.dutyKzt }]),
    ...(!none && hasAntiDumping(result) ? [{ label: 'Антидемпинг', value: result.totals.antiDumpingKzt }] : []),
    ...(none ? [] : [{ label: 'НДС', value: result.totals.vatKzt }]),
    { label: 'Сбор', value: result.totals.feeKzt, title: 'Таможенный сбор' },
  ]
  const total = displayNumber(result.totals.customsPaymentsKzt)
  const usdText = (value: number | null) => value === null ? '—' : formatMoney(moneyText(value), 'USD')
  // Пошлина по ВТО: «К оплате» двумя частями — товары со ставкой РК по ВТО (сумма колонки «К оплате» их строк) и остальные,
  // по ЕТТ (итог минус ВТО: сюда же сбор строк с ошибкой, который входит в итог). В тиынах — части в сумме дают итог.
  // Ни у одной строки нет ставки ВТО (старый сервер или ставок РК нет) — таблицы нет.
  const wtoRows = notCalculated || sirTotal === null ? [] : result.items.filter((item) => !item.excluded && item.wtoRate)
  const wtoCents = wtoRows.reduce((total, item) => total + Math.round((parseCalculatorNumber(rowPaymentKzt(item)) ?? 0) * 100), 0)
  const rate = parseCalculatorNumber(result.usdKzt)
  const wtoParts = wtoRows.length === 0 ? [] : [
    { label: 'ЕТТ', cents: Math.round((sirTotal ?? 0) * 100) - wtoCents, title: 'Растаможка товаров без ставки РК по ВТО (по ЕТТ)' },
    { label: 'ВТО', cents: wtoCents, title: 'Растаможка товаров со ставкой РК по ВТО' },
  ]

  return (
    <section className={calculating ? 'rs-summary card calculating' : 'rs-summary card'} aria-label="Итоги расчёта" aria-busy={calculating}>
      <div className={notCalculated ? 'rs-sum-in' : 'rs-sum-in done'}>
        <div className="rs-sum-total">
          {/* «≈ USD», «без N строк» и «пересчёт…» — мелко в строке подписи: итог в две строки, как слагаемые. */}
          <span className="rs-sum-label">К оплате{!notCalculated && <><span className="rs-sum-sub">
            {` · ≈ ${usdText(usd)}`}
            {!problems && missing > 0 && ` · без ${missing} из ${result.totals.totalCount} строк`}
            {calculating && <em> · пересчёт…</em>}
          </span></>}</span>
          <span className="rs-sum-value">
            {/* Сумма по нажатию копируется без пробелов — для вставки в Excel. «—» и «расчёт не завершён» — одной строкой. */}
            <strong aria-live="polite" className={notCalculated ? 'empty' : undefined}>{notCalculated ? '—' : <><CopyCode code={total} number />{' '}KZT</>}</strong>
            {notCalculated && <span className="rs-sum-sub">расчёт не завершён{calculating && <em> · пересчёт…</em>}</span>}
          </span>
          <dl className="rs-sum-tip" role="tooltip">
            <div><dt>Таможенная стоимость</dt><dd>{formatMoney(known(result.totals.customsValueKzt), 'KZT')}</dd></div>
            {delivery && <div><dt>Доставка</dt><dd>{formatMoney(result.totals.totalDeliveryUsd, 'USD')} <small>· не входит в растаможку</small></dd></div>}
            {result.usdKzt && <div><dt>Курс USD</dt><dd>{formatMoney(result.usdKzt, 'KZT')}{result.assessmentDate && <small> на <time dateTime={result.assessmentDate.slice(0, 10)}>{formatRuDate(result.assessmentDate)}</time></small>}</dd></div>}
            {/* Курс EUR — когда он нужен смете (пошлина или стоимость в евро). */}
            {result.eurKzt && <div><dt>Курс EUR</dt><dd>{formatMoney(result.eurKzt, 'KZT')}</dd></div>}
          </dl>
        </div>
        {wtoParts.length > 0 && <table className="rs-wto-sum" aria-label="Растаможка по ЕТТ и по ВТО">
          <tbody>
            {wtoParts.map((part) => <tr key={part.label} title={part.title}><th scope="row">{part.label}</th><td>{formatMoney(moneyText(part.cents / 100), 'KZT')}</td><td>{usdText(rate !== null && rate > 0 ? part.cents / 100 / rate : null)}</td></tr>)}
          </tbody>
        </table>}
        <dl className="rs-sum-parts">
          {parts.map((part) => <div className="rs-part" key={part.label} title={part.title}>
            <dt>{part.label}</dt>
            <dd>{formatMoney(part.value, 'KZT')}</dd>
          </div>)}
          {/* По СУР — насколько больше или меньше, чем по инвойсу; по нажатию — сравнение. */}
          {diff !== null && <div className="rs-part">
            <dt>Разница с инвойсом</dt>
            <dd><button type="button" className="button-link rs-sum-diff" onClick={onCompare} title="Открыть сравнение: по инвойсу и по СУР">{diff > 0 ? '+' : diff < 0 ? '−' : ''}{formatMoney(moneyText(Math.abs(diff) / 100), 'KZT')}</button></dd>
          </div>}
        </dl>
        {footer}
        <div className="rs-sum-tools">{tools}</div>
        {/* Проблемы — своей полосой под итогами, над «Таможенной стоимостью» (порядок — в ResultSummary.css). */}
        {problems && <div className="rs-sum-problems">{problems}</div>}
      </div>
    </section>
  )
}
