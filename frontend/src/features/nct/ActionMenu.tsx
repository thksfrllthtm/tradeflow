import { ReactNode } from 'react'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'

export type ActionMenuItem = { key: string; label: string; detail?: string; onClick: () => void }

// Кнопка с меню действий: «Скачать ⌄» в шапке партии, «Единица ⌄» в заголовке колонки.
// caption — что сделает выбор; align — к какому краю кнопки прижать меню.
export function ActionMenu({ label, className, menuClassName, title, disabled, caption, items, align = 'left' }: {
  label: ReactNode; className: string; menuClassName?: string; title?: string; disabled?: boolean; caption?: string; items: ActionMenuItem[]; align?: 'left' | 'right'
}) {
  const menu = usePopover()
  return <>
    <button ref={menu.anchor} type="button" className={className} disabled={disabled} title={title} aria-haspopup="menu" aria-expanded={menu.open}
      onClick={menu.toggle}>{label}</button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align={align === 'right' ? 'end' : 'start'}
      className={`nct-action-menu ${menuClassName ?? ''}`.trim()}>
      {caption && <p className="menu-label">{caption}</p>}
      {items.map((item) => <MenuItem key={item.key} onClick={item.onClick}>
        <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
      </MenuItem>)}
    </Menu>
  </>
}
