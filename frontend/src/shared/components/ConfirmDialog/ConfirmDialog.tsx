import { ReactNode, createContext, useCallback, useContext, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'

export type ConfirmOptions = {
  // Вопрос — заголовок окна.
  title: string
  // Основная кнопка — названа действием: «Удалить», «Заменить», «Очистить».
  action: string
  // Красная кнопка — когда пропадают данные, введённые человеком (удаление, сброс правок без возврата).
  danger?: boolean
  // Кнопка отказа, если «Отмена» двусмысленна (вопрос сам про отмену): «Продолжить правку».
  cancel?: string
  text?: ReactNode
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>

// Без ConfirmProvider (тесты) — системный confirm с тем же вопросом.
const ConfirmContext = createContext<Confirm>((options) => Promise.resolve(window.confirm(options.title)))

// Подтверждение действия: const confirm = useConfirm(); if (!(await confirm({ title, action }))) return
export function useConfirm() {
  return useContext(ConfirmContext)
}

type Request = { options: ConfirmOptions; resolve: (value: boolean) => void }

// Одно окно подтверждения на приложение (в main.tsx вокруг App).
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null)
  const confirm = useCallback<Confirm>((options) => new Promise((resolve) => {
    setRequest((previous) => { previous?.resolve(false); return { options, resolve } })
  }), [])
  const answer = (value: boolean) => { request?.resolve(value); setRequest(null) }

  return <ConfirmContext.Provider value={confirm}>
    {children}
    {request && <ConfirmDialog {...request.options} onAnswer={answer} />}
  </ConfirmContext.Provider>
}

// Окно 440px: вопрос в заголовке, «Отмена» (в фокусе) и действие. Esc и щелчок мимо — отмена.
export function ConfirmDialog({ title, action, danger, cancel = 'Отмена', text, onAnswer }: ConfirmOptions & { onAnswer: (value: boolean) => void }) {
  return <Modal title={title} width={440} className="confirm-dialog" onClose={() => onAnswer(false)}
    footer={<>
      <Button variant="secondary" autoFocus onClick={() => onAnswer(false)}>{cancel}</Button>
      <Button variant={danger ? 'danger' : 'primary'} onClick={() => onAnswer(true)}>{action}</Button>
    </>}>
    {text}
  </Modal>
}
