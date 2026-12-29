import { DragEvent, ReactNode, useState } from 'react'
import { IconButton } from '../Button/Button'
import { CloseIcon, UploadIcon } from '../icons'
import './DropZone.css'

type Props = {
  accept: string
  // Один файл — onFile; несколько (multiple) — onFiles со всеми выбранными или перетащенными файлами.
  onFile?: (file: File) => void
  onFiles?: (files: File[]) => void
  multiple?: boolean
  title: ReactNode
  hint?: ReactNode
  // Что будет после загрузки — по порядку.
  steps?: ReactNode[]
  disabled?: boolean
  label?: string
  // Невысокая зона — в боковой панели и рядом с другой зоной.
  compact?: boolean
  // «Файл выбран»: зона сворачивается в строку — подпись (title) и этот текст (обычно имя файла).
  // Щелчок и перетаскивание работают как раньше: заменить файл или добавить ещё.
  filled?: ReactNode
  // Подсказка при наведении на свёрнутую зону.
  filledTitle?: string
  // Есть — у выбранного файла кнопка «Убрать файл».
  onClear?: () => void
}

// Зона загрузки файла: щелчок или перетаскивание. Фон — бледная сетка листа Excel, к центру растворяется;
// при наведении и перетаскивании зеленеет. Тип файла при перетаскивании не проверяется — это делает вызывающий.
export function DropZone({ accept, onFile, onFiles, multiple, title, hint, steps, disabled, label, compact, filled, filledTitle, onClear }: Props) {
  const [dragging, setDragging] = useState(false)
  const isFilled = filled !== undefined && filled !== null && filled !== false

  function take(list: FileList | null | undefined) {
    const files = [...(list ?? [])]
    if (files.length === 0 || disabled) return
    if (onFiles) onFiles(multiple ? files : files.slice(0, 1))
    else onFile?.(files[0])
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragging(false)
    take(event.dataTransfer.files)
  }

  return <label className={['drop-zone', compact && 'compact', isFilled && 'filled', dragging && 'dragging', disabled && 'busy'].filter(Boolean).join(' ')}
    title={isFilled ? filledTitle : undefined}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }} onDrop={onDrop}>
    <input type="file" accept={accept} multiple={multiple} disabled={disabled} aria-label={label}
      onChange={(event) => { const files = event.target.files; take(files); event.target.value = '' }} />
    {isFilled
      ? <><b>{title}</b><span className="drop-zone-file">{filled}</span>
        {/* preventDefault: кнопка внутри label — щелчок не должен открыть выбор файла. */}
        {onClear && <IconButton size="xs" tone="ghost" className="drop-zone-clear" label="Убрать файл" disabled={disabled} onClick={(event) => { event.preventDefault(); onClear() }}><CloseIcon size={14} /></IconButton>}</>
      : <>
        {/* Подложка 56 с иконкой 24; в компактной зоне — 40 с иконкой 20. */}
        <span className={compact ? 'drop-zone-icon icon-tile lg' : 'drop-zone-icon icon-tile xl'}><UploadIcon size={compact ? 20 : 24} /></span>
        <b>{title}</b>
        {hint && <span>{hint}</span>}
        {steps && <ol className="drop-zone-steps">{steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
      </>}
  </label>
}
