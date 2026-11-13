import { RefObject, useEffect } from 'react'
import { pushEscape } from './useEscape'
import { useStableCallback } from './useStableCallback'

// Слои поверх страницы: вложенный поповер, окно (в том числе подтверждение), боковая панель, тосты.
const LAYERS = '.popover, .modal-backdrop, .drawer-backdrop'

// Щелчок в слое, открытом позже нашего (он в документе после нашего элемента), или в тосте — не «мимо»:
// список внутри поповера, окно подтверждения поверх меню или панели не закрывают их.
function inLaterLayer(path: EventTarget[], own: HTMLElement | null) {
  return path.some((target) => target instanceof HTMLElement && (target.id === 'toast-region'
    || (!!own && target !== own && target.matches(LAYERS) && !!(own.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING))))
}

// Закрытие меню, поповера или панели: щелчок мимо (вне всех refs) и Esc.
// Esc идёт через общий стек (useEscape): меню внутри окна закрывается первым, окно остаётся.
export function useDismiss(refs: RefObject<HTMLElement | null>[], onDismiss: () => void, enabled = true) {
  const dismiss = useStableCallback(onDismiss)
  useEffect(() => {
    if (!enabled) return
    const onPointer = (event: PointerEvent) => {
      const path = event.composedPath()
      if (refs.some((ref) => ref.current && path.includes(ref.current)) || inLaterLayer(path, refs[0]?.current ?? null)) return
      dismiss()
    }
    document.addEventListener('pointerdown', onPointer, true)
    const popEscape = pushEscape(dismiss)
    return () => { document.removeEventListener('pointerdown', onPointer, true); popEscape() }
    // refs — объекты useRef, стабильны.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, dismiss])
}
