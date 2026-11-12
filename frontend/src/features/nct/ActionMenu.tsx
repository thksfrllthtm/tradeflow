import { ReactNode, useEffect, useRef, useState } from 'react'

export type ActionMenuItem = { key: string; label: string; detail?: string; onClick: () => void }

// Кнопка с меню действий (оформление — как у списка ОКТРУ): «Скачать ⌄» в шапке партии, «Единица ⌄» в заголовке
// колонки. caption — что сделает выбор; align — к какому краю кнопки прижать меню. Закрывается кликом мимо,
// Esc и прокруткой.
export function ActionMenu({ label, className, menuClassName, title, disabled, caption, items, align = 'left' }: {
  label: ReactNode; className: string; menuClassName?: string; title?: string; disabled?: boolean; caption?: string; items: ActionMenuItem[]; align?: 'left' | 'right'
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!anchor) return
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!pop.current?.contains(target) && !button.current?.contains(target)) setAnchor(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setAnchor(null); button.current?.focus() } }
    document.addEventListener('mousedown', outside)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor])

  const place = !anchor ? {} : align === 'right'
    ? { top: anchor.bottom + 6, right: Math.max(8, window.innerWidth - anchor.right) }
    : { top: anchor.bottom + 6, left: Math.max(8, Math.min(anchor.left - 10, window.innerWidth - 268)) }

  return <>
    <button ref={button} type="button" className={className} disabled={disabled} title={title} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
      onClick={() => setAnchor(anchor ? null : button.current!.getBoundingClientRect())}>{label}</button>
    {anchor && <div ref={pop} className="nct-picker-pop" style={place}>
      <div className={`nct-picker-menu nct-action-menu ${menuClassName ?? ''}`.trim()} role="menu">
        {caption && <p>{caption}</p>}
        {items.map((item) => <button key={item.key} type="button" role="menuitem" onClick={() => { setAnchor(null); item.onClick() }}>
          <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
        </button>)}
      </div>
    </div>}
  </>
}
