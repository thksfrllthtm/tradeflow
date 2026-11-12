import { DragEvent, ReactNode, useState } from 'react'
import { UploadIcon } from '../icons'
import './DropZone.css'

type Props = {
  accept: string
  onFile: (file: File) => void
  title: ReactNode
  hint?: ReactNode
  // Что будет после загрузки — по порядку.
  steps?: ReactNode[]
  disabled?: boolean
  label?: string
  // Невысокая зона — в боковой панели.
  compact?: boolean
}

// Зона загрузки файла: щелчок или перетаскивание. Фон — бледная сетка листа Excel, к центру растворяется;
// при наведении и перетаскивании зеленеет. Тип файла при перетаскивании не проверяется — это делает вызывающий.
export function DropZone({ accept, onFile, title, hint, steps, disabled, label, compact }: Props) {
  const [dragging, setDragging] = useState(false)

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file && !disabled) onFile(file)
  }

  return <label className={['drop-zone', compact && 'compact', dragging && 'dragging', disabled && 'busy'].filter(Boolean).join(' ')}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }} onDrop={onDrop}>
    <input type="file" accept={accept} disabled={disabled} aria-label={label}
      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onFile(file) }} />
    <span className="drop-zone-icon"><UploadIcon /></span>
    <b>{title}</b>
    {hint && <span>{hint}</span>}
    {steps && <ol className="drop-zone-steps">{steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
  </label>
}
