import { ReactNode, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon } from '@/shared/components/icons'
import { useStableCallback } from '@/shared/hooks/useStableCallback'

type Props = {
  tone?: 'error' | 'ok' | 'info'
  // Необязательное действие («Отменить»).
  action?: { label: string; onClick: () => void }
  onClose: () => void
  // Через сколько мс скрыть самому. По умолчанию: с действием — 8 с, «готово» и info — 5 с, ошибка — висит до закрытия.
  duration?: number
  children: ReactNode
}

// Общий столбец тостов сверху справа под шапкой: несколько тостов встают друг под друга.
function region() {
  let element = document.getElementById('toast-region')
  if (!element) {
    element = document.createElement('div')
    element.id = 'toast-region'
    element.className = 'toast-region'
    document.body.appendChild(element)
  }
  return element
}

// Всплывающее сообщение о результате действия. Показывается, пока смонтирован; скрывается крестиком или по таймеру.
export function Toast({ tone = 'error', action, onClose, duration, children }: Props) {
  const close = useStableCallback(onClose)
  const ms = duration ?? (action ? 8000 : tone === 'error' ? 0 : 5000)
  // Новый текст — таймер заново.
  const text = typeof children === 'string' ? children : undefined
  useEffect(() => {
    if (!ms) return
    const timer = window.setTimeout(close, ms)
    return () => window.clearTimeout(timer)
  }, [ms, text, close])

  return createPortal(
    <div className={`toast ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="toast-body">{children}</div>
      {action && <button type="button" className="button-link toast-action" onClick={() => { action.onClick(); close() }}>{action.label}</button>}
      <button type="button" className="icon-button ghost xs" onClick={close} aria-label="Закрыть"><CloseIcon size={14} /></button>
    </div>,
    region(),
  )
}
