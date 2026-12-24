import { useRef, useState } from 'react'
import { StateErrorIcon, StateTodoIcon, StateWarnIcon } from '@/shared/components/icons'
import { useDismiss } from '@/shared/hooks/useDismiss'
import { plural } from '@/shared/lib/plural'
import { rowRangeParts } from '@/shared/lib/rowRangeParts'
import { ProblemGroup } from '../../lib/errorGroups'
import './CalculationErrors.css'

type Props = {
  groups: ProblemGroup[]
  onBackToReview: () => void
  // «Подобрать цены»; нет — кнопки нет (режим СУР).
  onPickPrices?: () => void
  onShowRow: (row: number) => void
}

const rowsText = (count: number) => `${count} ${plural(count, 'строка', 'строки', 'строк')}`
const countText = (group: ProblemGroup) => group.rows.length > 0 ? ` — ${rowsText(group.rows.length)}` : ''

const ICON = { error: StateErrorIcon, todo: StateTodoIcon, warn: StateWarnIcon }
const ProblemIcon = ({ tone }: { tone: ProblemGroup['tone'] }) => { const Icon = ICON[tone]; return <span className="rs-problem-icon"><Icon size={12} /></span> }

// Проблемы расчёта — строка в полосе проблем карточки итогов (ResultSummary): первая (главная) проблема со счётчиком
// строк, «и ещё N» и кнопка действия. «Показать» открывает слой со всеми проблемами и номерами строк (номер — переход
// к строке); закрывается повторным нажатием, Esc и щелчком мимо. Ошибки (нет кода, ставок) — красные, нет цены —
// следующий шаг (жёлтый), предупреждения — жёлтые.
export function CalculationErrors({ groups, onBackToReview, onPickPrices, onShowRow }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useDismiss([ref], () => setOpen(false), open)
  if (groups.length === 0) return null
  const blocking = groups.some((group) => group.tone === 'error')
  const [first, ...rest] = groups
  const expandable = rest.length > 0 || first.rows.length > 0
  const more = rest.length > 0 ? ` · и ещё ${rest.length}` : ''

  function action(group: ProblemGroup) {
    // Нет кода — главное действие экрана: зелёная кнопка.
    if (group.kind === 'code') return <button type="button" className="sm rs-problem-action" onClick={onBackToReview} title="Перейти к проверке строк">Перейти к проверке строк</button>
    // Не «Подобрать цены ИИ»: кнопка с этим именем на экране одна — в полосе итогов.
    if (group.kind === 'price' && onPickPrices) return <button type="button" className="secondary sm rs-problem-action" onClick={onPickPrices} title="Подобрать цены">Подобрать цены</button>
    return null
  }

  const rows = (group: ProblemGroup) => <span className="rs-problem-rows">
    {rowRangeParts(group.rows).map((part, index) => <span key={part.label}>{index > 0 && ', '}<button type="button" className="button-link" onClick={() => { setOpen(false); onShowRow(part.first) }} title={`Показать строку ${part.first}`}>№ {part.label}</button></span>)}
  </span>

  return (
    <span ref={ref} className={`rs-problems ${first.tone}`} aria-label="Что мешает завершить расчёт" role={blocking ? 'alert' : 'status'}>
      <ProblemIcon tone={first.tone} />
      <span className="rs-problem-text" title={`${first.text}${countText(first)}${more}`}><b>{first.text}</b>{countText(first)}{more}</span>
      {expandable && <span className="rs-problem-more">· <button type="button" className="button-link rs-problem-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Скрыть' : 'Показать'}</button></span>}
      {action(first)}
      {open && <ul className="rs-problems-list">
        {groups.map((group) => <li key={group.text} className={group.tone}>
          <ProblemIcon tone={group.tone} />
          <span className="rs-problem-text"><b>{group.text}</b>{countText(group)}{group.rows.length > 0 && <>: {rows(group)}</>}</span>
          {action(group)}
        </li>)}
      </ul>}
    </span>
  )
}
