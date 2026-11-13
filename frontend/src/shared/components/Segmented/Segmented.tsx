import { KeyboardEvent, ReactNode, useRef } from 'react'

export type SegmentedOption<T extends string> = {
  value: T
  label: ReactNode
  // Счётчик справа (.count); тон — warn / error.
  count?: number
  countTone?: 'warn' | 'error'
  title?: string
  disabled?: boolean
}

type Props<T extends string> = {
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  // tablist — переключает панели (вкладки); radiogroup — фильтр строк или выбор значения.
  role: 'tablist' | 'radiogroup'
  label: string
  className?: string
}

// Сегменты (.dir-seg): одна остановка Tab, по сегментам — стрелками, Home и End; выбор идёт вслед за фокусом.
export function Segmented<T extends string>({ options, value, onChange, role, label, className }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null)
  const enabled = options.filter((option) => !option.disabled)

  function onKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = enabled.findIndex((option) => option.value === value)
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? enabled[(index + 1) % enabled.length]
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? enabled[(index - 1 + enabled.length) % enabled.length]
      : event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled[enabled.length - 1] : undefined
    if (!next) return
    event.preventDefault()
    onChange(next.value)
    ref.current?.querySelector<HTMLButtonElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus()
  }

  const tab = role === 'tablist'
  // Ни один сегмент не выбран (значение вне списка) — остановка Tab на первом доступном.
  const stop = options.some((option) => option.value === value) ? value : enabled[0]?.value
  return <div ref={ref} className={className ? `dir-seg ${className}` : 'dir-seg'} role={role} aria-label={label}>
    {options.map((option) => {
      const selected = option.value === value
      return <button key={option.value} type="button" data-value={option.value} role={tab ? 'tab' : 'radio'}
        aria-selected={tab ? selected : undefined} aria-checked={tab ? undefined : selected} tabIndex={option.value === stop ? 0 : -1}
        className={selected ? 'active' : undefined} title={option.title} disabled={option.disabled}
        onClick={() => onChange(option.value)} onKeyDown={onKey}>
        {option.label}{option.count !== undefined && <span className={option.countTone ? `count ${option.countTone}` : 'count'}>{option.count}</span>}
      </button>
    })}
  </div>
}
