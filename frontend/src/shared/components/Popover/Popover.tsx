import { ButtonHTMLAttributes, CSSProperties, ReactNode, RefObject, createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDismiss } from '@/shared/hooks/useDismiss'
import '@/shared/styles/popover.css'

type PopoverProps = {
  // Элемент, к которому привязан поповер (кнопка «···», поле). Щелчок по нему не считается «мимо».
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  // По какому краю якоря выровнять: start — левый, end — правый.
  align?: 'start' | 'end'
  // С какой стороны якоря открываться: снизу (по умолчанию) или сверху (поле внизу экрана). Не помещается — с другой.
  side?: 'bottom' | 'top'
  // Ширина в px; 'anchor' — по ширине якоря (выпадающий список поля). Без неё — по содержимому.
  width?: number | 'anchor'
  role?: 'menu' | 'dialog' | 'listbox'
  label?: string
  id?: string
  className?: string
  // false — фокус при Esc не возвращается на якорь (якорь — поле, фокус и так в нём).
  returnFocus?: boolean
  children: ReactNode
}

const GAP = 4
const EDGE = 8

// Закрыть поповер из пункта меню.
const CloseContext = createContext<(() => void) | null>(null)

// Есть ли у элемента предок-слой: position fixed/sticky (окно, боковая панель) или свой z-index выше выпадашек
// (шапка): тогда поповер поднимается над ними (.layered), иначе — обычный уровень выпадашек.
function inLayer(element: HTMLElement | null) {
  const dropdown = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--z-dropdown')) || 40
  for (let node = element?.parentElement; node && node !== document.body; node = node.parentElement) {
    const { position, zIndex } = getComputedStyle(node)
    if (position === 'fixed' || position === 'sticky' || (position !== 'static' && parseInt(zIndex) > dropdown)) return true
  }
  return false
}

// Выпадающее меню или поповер. Рисуется в <body> (position: fixed) — не обрезается краем окна,
// панели или таблицы и не уходит под них. Открывается под якорем; не помещается снизу — над ним;
// по горизонтали не выходит за экран. Щелчок мимо и Esc закрывают.
export function Popover({ anchor, open, onClose, align = 'start', side = 'bottom', width, role, label, id, className, returnFocus = true, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  // До первого размещения — прозрачный в углу экрана (не visibility: hidden — иначе autoFocus внутри не сработает).
  const [style, setStyle] = useState<CSSProperties>({ top: 0, left: 0, opacity: 0 })
  const [layered, setLayered] = useState(false)

  // Вложенный поповер, окно подтверждения поверх и тосты щелчком «мимо» не считаются (useDismiss).
  useDismiss([ref, anchor], () => {
    const focusInside = ref.current?.contains(document.activeElement)
    onClose()
    if (returnFocus && focusInside) anchor.current?.focus({ preventScroll: true })
  }, open)

  useLayoutEffect(() => {
    if (!open) return
    setLayered(inLayer(anchor.current))
    const place = () => {
      const box = anchor.current?.getBoundingClientRect()
      const pop = ref.current
      if (!box || !pop) return
      const w = width === 'anchor' ? box.width : width ?? pop.offsetWidth
      const h = pop.offsetHeight
      const below = window.innerHeight - box.bottom - GAP - EDGE
      const above = box.top - GAP - EDGE
      const up = side === 'top' ? !(h > above && below > above) : h > below && above > below
      const maxHeight = Math.max(120, up ? above : below)
      const top = up ? Math.max(EDGE, box.top - GAP - Math.min(h, maxHeight)) : box.bottom + GAP
      const wanted = align === 'end' ? box.right - w : box.left
      const left = Math.min(Math.max(EDGE, wanted), window.innerWidth - EDGE - w)
      // Высота до края экрана — переменной: CSS компонента может опустить потолок (max-height: min(280px, var(--popover-max))).
      setStyle({ top, left: Math.max(EDGE, left), width: width === undefined ? undefined : w, '--popover-max': `${maxHeight}px` } as CSSProperties)
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, anchor, align, side, width])

  if (!open) return null
  return createPortal(
    <div ref={ref} id={id} role={role} aria-label={label} className={['popover', layered && 'layered', className].filter(Boolean).join(' ')} style={style}>
      <CloseContext.Provider value={onClose}>{children}</CloseContext.Provider>
    </div>,
    document.body,
  )
}

// Меню — поповер с role="menu"; пункты — MenuItem, подпись группы — <p className="menu-label">, разделитель — <hr>.
export function Menu(props: Omit<PopoverProps, 'role'>) {
  return <Popover {...props} role="menu" />
}

// Состояние поповера: ref для якоря, открыт ли, переключить, закрыть.
export function usePopover<T extends HTMLElement = HTMLButtonElement>() {
  const anchor = useRef<T>(null)
  const [open, setOpen] = useState(false)
  return { anchor, open, setOpen, toggle: () => setOpen((value) => !value), close: () => setOpen(false) }
}

type MenuItemProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: ReactNode
  danger?: boolean
  // Не закрывать меню после нажатия.
  keepOpen?: boolean
}

// Пункт меню: 36px, 0 12px, скругление 8px, --fs-md / 500. После нажатия меню закрывается.
export function MenuItem({ icon, danger, keepOpen, className, onClick, children, type = 'button', ...rest }: MenuItemProps) {
  const close = useContext(CloseContext)
  return <button {...rest} type={type} role="menuitem" className={['menu-item', danger && 'danger', className].filter(Boolean).join(' ')}
    onClick={(event) => { onClick?.(event); if (!keepOpen && !event.defaultPrevented) close?.() }}>
    {icon}{children}
  </button>
}
