import { KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { ChevronDownIcon } from '@/shared/components/icons'
import { Popover } from '@/shared/components/Popover/Popover'
import './AntiDumpingChooser.css'

// Вариант ставки антидемпинга с сервера (реестр ЕЭК): страна, производитель или вид товара, ставка.
type AntiDumpingOption = { key: string; measure: string; shortName: string; country: string; countryName: string; label: string; percent: string; others: boolean }
// Антидемпинг строки в снимке результата расчёта.
export type AntiDumpingInfo = { status?: string; number?: string; percent?: string; text?: string; selected?: string; options?: AntiDumpingOption[]; documentUrl?: string }

const NO_ANTIDUMPING = 'none'

const percent = (value?: string) => value ? `${value.replace('.', ',')}%` : ''

// on — начислен, off — не начисляется, ask — сотруднику нужно выбрать или проверить вариант.
export function antiDumpingTone(info?: AntiDumpingInfo): 'on' | 'off' | 'ask' | '' {
  if (!info?.options?.length) return ''
  const status = info.status ?? ''
  return status === 'applied' || status === 'chosen' ? 'on' : status === 'declined' || status === 'other-country' ? 'off' : 'ask'
}

type Props = { info: AntiDumpingInfo; choice?: string; disabled: boolean; onChoose: (key: string) => void }

// Кнопка под пошлиной строки: все варианты антидемпинга по мерам, под которые попадает код —
// страна, производитель, ставка; «Не начислять» и «Как по стране». Выбор пересчитывает строку.
export function AntiDumpingChooser({ info, choice, disabled, onChoose }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const options = info.options ?? []

  const groups = useMemo(() => {
    const words = query.trim().toLowerCase()
    const byMeasure = new Map<string, AntiDumpingOption[]>()
    for (const option of options) {
      if (words && !`${option.countryName} ${option.label} ${option.measure} ${option.shortName}`.toLowerCase().includes(words)) continue
      byMeasure.set(option.measure, [...(byMeasure.get(option.measure) ?? []), option])
    }
    return [...byMeasure.values()]
  }, [options, query])

  // Открытое меню: фокус — в поиск (вариантов больше 8) или на выбранный вариант (или первый). Через кадр:
  // до того как поповер встанет на место, он скрыт и фокус не принимает.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      const menu = menuRef.current
      ;(options.length > 8 ? menu?.querySelector<HTMLInputElement>('.dump-menu-search')
        : menu?.querySelector<HTMLButtonElement>('button[aria-checked="true"]') ?? menu?.querySelector<HTMLButtonElement>('button'))?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, options.length])

  if (options.length === 0) return null
  const status = info.status ?? ''
  // Короткая подпись не расширяет колонку пошлины; полная — в подсказке и для экранного диктора.
  const [label, fullLabel] = status === 'applied' || status === 'chosen' ? [`АД ${percent(info.percent)}`, `антидемпинг ${percent(info.percent)}`]
    : status === 'declined' ? ['АД: нет', 'антидемпинг не начисляется']
      : status === 'other-country' ? ['АД: не для страны', 'антидемпинг не для этой страны']
        : status === 'stale' ? ['АД: выбрать заново', 'антидемпинг: выбрать ставку заново']
          : status === 'possible' ? ['АД: возможно', 'антидемпинг возможен — проверьте']
            : ['АД: выбрать', 'антидемпинг: выбрать ставку']
  const tone = antiDumpingTone(info)
  const selected = choice || info.selected || ''

  function pick(key: string) {
    setOpen(false)
    setQuery('')
    buttonRef.current?.focus()
    if (key !== (choice ?? '')) onChoose(key)
  }

  // Стрелки вверх и вниз — по вариантам и кнопкам меню.
  function moveFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (buttons.length === 0) return
    event.preventDefault()
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (at + 1) % buttons.length : (at <= 0 ? buttons.length - 1 : at - 1)
    buttons[next].focus()
  }

  return <>
    <button ref={buttonRef} type="button" className={`dump-choose ${tone}`} disabled={disabled} title={info.text || fullLabel} aria-label={fullLabel} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(!open)}>{label}<ChevronDownIcon size={14} /></button>
    <Popover anchor={buttonRef} open={open} onClose={() => setOpen(false)} width={380} role="dialog" label="Варианты антидемпинга">
      {/* Выбор одного варианта, компактно: строка — кружок, что сделать и серым к кому относится; выбранный — заполненный
          кружок на зелёном фоне. «Не начислять» и «Как по стране» — такие же варианты под чертой. Пояснение меры — в подсказке кнопки. */}
      <div ref={menuRef} className="dump-menu" onKeyDown={moveFocus}>
        <p className="dump-menu-title">Как считать антидемпинг по этой строке</p>
        {options.length > 8 && <input className="dump-menu-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Страна или производитель" aria-label="Найти вариант" />}
        <div className="dump-menu-list" role="radiogroup" aria-label="Вариант антидемпинга">
          {groups.map((group) => <section key={group[0].measure}>
            <h4>Мера {group[0].measure} «{group[0].shortName}»</h4>
            {group.map((option) => <button key={option.key} type="button" role="radio" aria-checked={selected === option.key} className={selected === option.key ? 'dump-option active' : 'dump-option'} onClick={() => pick(option.key)}>
              <span className="dump-option-main">Начислить <b>{percent(option.percent)}</b></span>
              <span className="dump-option-sub" title={`${option.countryName} · ${option.label}`}>{option.countryName} · {option.label}</span>
            </button>)}
          </section>)}
          {groups.length === 0 && <p className="dump-menu-empty">{NOTHING_FOUND_SHORT}</p>}
          <section className="dump-menu-other">
            <button type="button" role="radio" aria-checked={selected === NO_ANTIDUMPING} className={selected === NO_ANTIDUMPING ? 'dump-option active' : 'dump-option'} onClick={() => pick(NO_ANTIDUMPING)}>
              <span className="dump-option-main">Не начислять</span>
            </button>
            {choice && <button type="button" role="radio" aria-checked={false} className="dump-option" onClick={() => pick('')}>
              <span className="dump-option-main">Как по стране сметы</span>
            </button>}
          </section>
        </div>
      </div>
    </Popover>
  </>
}
