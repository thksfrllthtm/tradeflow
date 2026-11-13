import { ReactNode } from 'react'
import { CloseIcon } from '@/shared/components/icons'

type Props = {
  tone?: 'error' | 'warn' | 'ok' | 'info'
  // Кнопка или ссылка справа («Повторить», «Открыть»).
  action?: ReactNode
  // Есть — справа крестик «Закрыть».
  onClose?: () => void
  className?: string
  children: ReactNode
}

// Сообщение в странице (в потоке, не плавает): ошибка загрузки списка над таблицей, предупреждение в блоке.
// Результат действия — не сюда, а в Toast.
export function Alert({ tone = 'error', action, onClose, className, children }: Props) {
  return <div className={['alert', tone, className].filter(Boolean).join(' ')} role={tone === 'error' ? 'alert' : 'status'}>
    <div className="alert-body">{children}</div>
    {action}
    {onClose && <button type="button" className="icon-button ghost xs" onClick={onClose} aria-label="Закрыть"><CloseIcon size={14} /></button>}
  </div>
}
