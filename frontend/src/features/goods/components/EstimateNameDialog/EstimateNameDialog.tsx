import { FormEvent, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { hasOwnName } from '@/shared/lib/estimateTitle'
import '@/shared/styles/drawer.css'

type Props = {
  fileName: string
  // Подпись основной кнопки: что будет после сохранения названия.
  action: string
  onSave: (name: string) => Promise<void>
  // true — название сохранено, false — отказ.
  onAnswer: (named: boolean) => void
}

// Окно «Название сметы»: без своего названия файл не загружается и строки не переходят к проверке.
export function EstimateNameDialog({ fileName, action, onSave, onAnswer }: Props) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Пустое и стандартное «Смета товаров · дата» — не название.
  const valid = hasOwnName(name)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy) return
    setBusy(true); setError('')
    try {
      await onSave(name)
      onAnswer(true)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  return <Modal title="Название сметы" subtitle={fileName && `Файл: ${fileName}`} onClose={() => { if (!busy) onAnswer(false) }} width={440}
    footer={<>
      <Button variant="secondary" onClick={() => onAnswer(false)} disabled={busy}>Отмена</Button>
      <Button type="submit" form="estimate-name-form" disabled={!valid} loading={busy} loadingText="Сохраняем…">{action}</Button>
    </>}>
    <form id="estimate-name-form" onSubmit={(event) => void submit(event)}>
      {error && <Alert>{error}</Alert>}
      <label className="drawer-field"><span>Название</span>
        <input value={name} onChange={(event) => setName(event.target.value)} readOnly={busy} autoFocus required maxLength={200} placeholder="Например: Инвойс 357-49" />
      </label>
    </form>
  </Modal>
}
