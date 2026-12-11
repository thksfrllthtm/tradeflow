import { useRef, useState } from 'react'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { decimalText, moneyText } from '@/shared/lib/rounding'
import { BudgetDistributionState } from '../../hooks/useBudgetDistribution'
import { NumberField } from '@/shared/components/NumberField/NumberField'
import { Button } from '@/shared/components/Button/Button'
import { ChevronDownIcon, InfoIcon, SparkleIcon } from '@/shared/components/icons'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { Alert } from '@/shared/components/Alert/Alert'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { BUDGET_MAX_GAP, BUDGET_MIN_GAP } from '../../lib/distributeBudget'
import { PRICE_CHECK_NOTE } from '../../lib/priceCheck'
import './BudgetTool.css'

const money = (value: number) => formatRuNumber(moneyText(value))

const hint = (min: string, max: string, over: boolean) => `Цены подбираются так, чтобы «Растаможка к оплате» была на ${min}–${max} USD ${over ? 'больше кассы (перерасход)' : 'меньше кассы (недостача)'}. По умолчанию — недостача ${BUDGET_MIN_GAP}–${BUDGET_MAX_GAP} USD. `
  + 'Строки с ценой (из Excel, по ИТП, вручную) не меняются; строки без цены с тем же кодом ТН ВЭД получают ту же цену. '
  + 'Откат — «Отменить».'

// Сумма бюджета, если введена правильно; иначе null.
export function budgetAmount(budget: BudgetDistributionState) {
  const text = budget.budget.trim()
  return /^\d+([.,]\d+)?$/.test(text) && Number(text.replace(',', '.')) > 0 ? Number(text.replace(',', '.')) : null
}

const budgetHint = (budget: BudgetDistributionState) => hint(budget.gapMin, budget.gapMax, budget.gapMode === 'over')

const AI_RUN_HINT = '«По товарам»: каждый товар оценивается отдельно (DeepSeek), у цены — пояснение. Разные товары одного кода получают разные цены, одинаковый товар (тот же код и название) — одну. Обычно 2–5 секунд; повторный подбор для тех же товаров — сразу.'

// Касса в карточке итогов: «9 456,49 / [9 500] USD» и остаток; итог последнего подбора — в подсказке у остатка.
// Подбор цен — кнопка «Подобрать цены ИИ», распределение под бюджет и откат — в её стрелке.
export function BudgetMeter({ budget, totalUsd }: { budget: BudgetDistributionState; totalUsd: number | null }) {
  const amount = budgetAmount(budget)
  const rest = amount !== null && totalUsd !== null ? amount - totalUsd : null
  const { summary } = budget
  const summaryText = summary
    ? `Последний подбор: ${money(summary.total)} USD из ${money(summary.budget)} · ${summary.gap >= 0 ? 'недостача' : 'перерасход'} ${money(Math.abs(summary.gap))} USD · строк с заданной ценой: ${summary.fixedRows} · пробных расчётов: ${summary.evaluations}`
    : budgetHint(budget)
  return <div className="budget-meter">
    <div className="budget-meter-top">
      <label className="budget-field" title={budgetHint(budget)}>
        <span>Касса</span>
        {totalUsd !== null && amount !== null && <b>{money(totalUsd)} /</b>}
        <span className="budget-input"><NumberField id="rs-budget" value={budget.budget} onChange={budget.setBudget} placeholder="сумма" aria-label="Касса растаможки, USD" /><i>USD</i></span>
      </label>
      {rest !== null && <span className={rest < 0 ? 'budget-rest over' : 'budget-rest'} title={summaryText}>{rest >= 0 ? `ещё ${money(rest)}` : `перерасход ${money(-rest)}`}</span>}
    </div>
  </div>
}

// Текущие настройки подбора одной строкой: «Итог меньше бюджета на 35–45 USD · 4 знака».
const budgetSettingsText = (budget: BudgetDistributionState) =>
  `Итог ${budget.gapMode === 'over' ? 'больше' : 'меньше'} кассы на ${budget.gapMin}–${budget.gapMax} USD · ${budget.priceDecimals} знака`

const usd = (value: number) => formatRuNumber(decimalText(value, 2))

export type RunMode = 'ai' | 'math'

export const WTO_BLOCKED = 'Подбор цен — только по обычной пошлине: переключите на «Обычный»'

type RunProps = {
  budget: BudgetDistributionState
  disabled: boolean
  // Главная (зелёная) кнопка — когда подбор цен и есть следующий шаг; иначе вторичная (белая).
  primary?: boolean
  // Почему подбор сейчас невозможен (нет кодов, у всех строк своя цена) — кнопки неактивны, причина в подсказке.
  blockedReason?: string
  // Пошлина по ВТО: подбор цен — только по ЕТТ, кнопка и стрелка неактивны.
  wto?: boolean
  // Запуск подбора: проверка бюджета и подтверждение замены цен — у вызывающего.
  onRun: (mode: RunMode) => void
  onUndo: () => void
  canUndo: boolean
  onRestore: () => void
  // Есть цены подбора, которые вернутся к ценам из файла; нет — «Вернуть цены из файла» неактивна.
  canRestore: boolean
}

// Разделённая кнопка [✨ Подобрать цены ИИ | ▾]: основная часть — подбор по товарам (ИИ); стрелка — одна панель:
// «Распределить под бюджет» по пропорциям с настройками (итог меньше или больше бюджета, на сколько, пример,
// знаков в цене), «Отменить подбор цен», «Вернуть цены из файла». Закрывается щелчком мимо и Esc.
export function BudgetRunButton({ budget, disabled: busyOuter, primary, blockedReason: blockedOuter, wto, onRun, onUndo, canUndo, onRestore, canRestore }: RunProps) {
  const disabled = busyOuter || Boolean(wto)
  const blockedReason = wto ? WTO_BLOCKED : blockedOuter
  const [open, setOpen] = useState(false)
  const caret = useRef<HTMLButtonElement>(null)
  const over = budget.gapMode === 'over'
  const gap = budget.gap
  const twoDecimals = budget.priceDecimals === 2
  const isDefault = budget.gapMin === String(BUDGET_MIN_GAP) && budget.gapMax === String(BUDGET_MAX_GAP) && !over && twoDecimals
  const amount = budgetAmount(budget)
  const settings = budgetSettingsText(budget)
  const busy = disabled || budget.running !== null
  const runBlocked = Boolean(blockedReason) || busy || !gap

  // Пример для понимания: бюджет → итог (или условный бюджет 11 000, пока сумма не введена).
  const example = amount ?? 11000
  const range = gap ? (over ? [example + gap.min, example + gap.max] : [example - gap.max, example - gap.min]) : null
  const act = (action: () => void) => () => { setOpen(false); action() }

  return <div className={primary ? 'budget-split primary' : 'budget-split'}>
    <Button variant={primary ? 'primary' : 'secondary'} className="budget-run" onClick={() => onRun('ai')} disabled={runBlocked} title={blockedReason ?? `${AI_RUN_HINT}\n${settings}`}
      icon={<SparkleIcon className={primary ? undefined : 'goods-ai-icon'} />} loading={budget.running !== null} loadingText={budget.running === 'ai' && !budget.evaluations ? 'Оцениваем товары…' : `Подбираем… ${budget.evaluations}`}>
      Подобрать цены ИИ
    </Button>
    <button type="button" className={[primary ? '' : 'secondary', 'budget-caret', open ? 'open' : ''].filter(Boolean).join(' ')} ref={caret} onClick={() => setOpen(!open)} disabled={disabled} aria-expanded={open} aria-haspopup="dialog" data-tip={wto ? WTO_BLOCKED : `Распределить под кассу, отменить подбор, вернуть цены из файла. ${settings}`} aria-label="Другие способы подбора цен">
      <ChevronDownIcon />
    </button>
    <Popover anchor={caret} open={open} onClose={() => setOpen(false)} align="end" width={330} role="dialog" label="Подбор цен">
      <div className="budget-settings">
        <p className="budget-settings-title">Распределить под кассу</p>
        <p className="budget-settings-note">Без ИИ: по истории цен, весу нетто или поровну</p>
        <p className="budget-settings-label">Итог</p>
        <Segmented role="radiogroup" label="Итог меньше или больше кассы" className="budget-gap-seg" value={over ? 'over' : 'under'} onChange={budget.setGapMode}
          options={[{ value: 'under', label: 'Меньше кассы' }, { value: 'over', label: 'Больше кассы' }]} />
        <div className="budget-gap-range">
          <span>на</span>
          <NumberField value={budget.gapMin} onChange={budget.setGapMin} aria-label="Разница с кассой от, USD" aria-invalid={!gap || undefined} />
          <span>–</span>
          <NumberField value={budget.gapMax} onChange={budget.setGapMax} aria-label="Разница с кассой до, USD" aria-invalid={!gap || undefined} />
          <span>USD</span>
        </div>
        <p className={gap ? 'budget-gap-example' : 'budget-gap-example invalid'}>
          {gap && range ? <>{amount ? 'Касса' : 'Например, касса'} {usd(example)} → итог {usd(range[0])}–{usd(range[1])}</> : 'Числа не меньше нуля, «от» не больше «до»'}
        </p>
        <div className="budget-settings-row">
          <span>Знаков в цене</span>
          <Segmented role="radiogroup" label="Знаков после запятой в подобранной цене" className="budget-gap-seg" value={String(budget.priceDecimals)} onChange={(value) => budget.setPriceDecimals(Number(value) as 2 | 3 | 4)}
            options={[{ value: '2', label: '2', title: 'Например, 0,62' }, { value: '3', label: '3', title: 'Например, 0,619' }, { value: '4', label: '4', title: 'Например, 0,6194' }]} />
        </div>
        <div className="budget-gap-foot">
          <button type="button" className="button-link budget-gap-link" onClick={budget.resetGap} disabled={isDefault}title={`По умолчанию: итог меньше кассы на ${BUDGET_MIN_GAP}–${BUDGET_MAX_GAP} USD, 2 знака`}>Сбросить к умолчанию</button>
          <button type="button" onClick={act(() => onRun('math'))} disabled={runBlocked} title={blockedReason ?? `${budgetHint(budget)}\n${settings}`}>Математический подбор</button>
        </div>
        <hr />
        <button type="button" className="menu-item budget-settings-item" onClick={act(onUndo)} disabled={!canUndo || busy} title={canUndo ? 'Вернуть цены до последнего подбора или сброса' : 'Подбора цен ещё не было'}>Отменить подбор цен</button>
        <button type="button" className="menu-item budget-settings-item" onClick={act(onRestore)} disabled={!canRestore || busy} title={canRestore ? 'Отменяет подбор под кассу: цены строк сметы — из файла и введённые вручную' : 'Подбора не было — цены и так из файла'}>Вернуть цены из файла</button>
      </div>
    </Popover>
  </div>
}

// Сообщение подбора — значок у кассы: по нажатию окошко с текстом. Строкой над таблицей не выводим — она сдвигала таблицу.
export function BudgetNotice({ text }: { text: string }) {
  const { anchor, open, toggle, close } = usePopover()
  if (!text) return null
  return <>
    <button type="button" ref={anchor} className="icon-button sm ghost budget-notice" onClick={toggle} aria-expanded={open} aria-haspopup="dialog" data-tip={text}>
      <InfoIcon />
      <span className="sr-only">{text}</span>
    </button>
    <Popover anchor={anchor} open={open} onClose={close} align="end" width={320} role="dialog" label="Сообщение подбора цен">
      <p className="budget-notice-text">{text}</p>
    </Popover>
  </>
}

// Предупреждение подбора. Сообщение — значок BudgetNotice в строке кассы, итог — в подсказке полосы бюджета, пояснения цен — в панели строки.
export function BudgetStatus({ budget, onFourDecimals }: { budget: BudgetDistributionState; onFourDecimals: () => void }) {
  // «У всех строк цена уже задана…» не показываем: замену цен спрашивает подтверждение у кнопки подбора.
  const warning = budget.warning.startsWith('У всех строк цена уже задана') ? '' : budget.warning
  if (!warning) return null
  // Цены упёрлись в 0,01 — предложить подбор заново с 4 знаками.
  const fourDecimals = budget.priceDecimals < 4 && warning.startsWith('Даже при минимальных ценах')
  return <div className="budget-status">
    {warning && <Alert tone="warn" className={fourDecimals ? 'budget-alert-action' : undefined} action={fourDecimals ? <Button variant="secondary" size="sm" onClick={onFourDecimals} disabled={budget.running !== null}>Подобрать с 4 знаками</Button> : undefined}>{warning}</Alert>}
  </div>
}

// Точка у цены, оценённой ИИ («По товарам»); пояснение — при наведении и в панели строки.
// Цена, исправленная проверкой ИИ, — точка другого цвета, в подсказке прежняя цена и причина.
export function AiDot({ note }: { note?: string }) {
  if (!note) return null
  return note.startsWith(PRICE_CHECK_NOTE)
    ? <span className="ai-dot ai-dot--checked" title={note} role="img" aria-label="Цена исправлена проверкой ИИ" />
    : <span className="ai-dot" title={`Цена оценена ИИ: ${note}`} role="img" aria-label="Цена оценена ИИ" />
}
