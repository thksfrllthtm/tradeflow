import { RefObject, useEffect } from 'react'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Фокус заперт в панели, пока она перекрывает страницу (enabled): Tab и Shift+Tab ходят по кругу внутри неё.
// При включении фокус переходит в панель (если он снаружи), при выключении — возвращается туда, где был.
// Поповеры и окна поверх панели (в <body> после неё) не мешают: Tab внутри них не перехватывается.
export function useFocusTrap(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const panel = ref.current
    if (!enabled || !panel) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return
      const active = document.activeElement
      // Фокус в слое поверх панели (меню, окно подтверждения) — это их Tab.
      if (active instanceof HTMLElement && !panel.contains(active) && active.closest('.popover, .modal-backdrop, .drawer-backdrop')) return
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.offsetParent !== null || item === active)
      if (items.length === 0) { event.preventDefault(); panel.focus(); return }
      const first = items[0], last = items[items.length - 1]
      if (!panel.contains(active)) { event.preventDefault(); first.focus(); return }
      if (event.shiftKey && (active === first || active === panel)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      // Фокус остался в панели или потерялся вместе с ней (панель убрана со страницы — фокус на <body>).
      const active = document.activeElement
      if (previous?.isConnected && (!active || active === document.body || panel.contains(active))) previous.focus({ preventScroll: true })
    }
  }, [ref, enabled])
}
