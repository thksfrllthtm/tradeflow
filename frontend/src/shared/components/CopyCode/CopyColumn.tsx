import { useEffect, useState } from 'react'
import { CopyIcon } from './CopyIcon'
import './CopyCode.css'

// Колонка в буфер для вставки в Excel (text + html); false — браузер не дал доступ к буферу.
// Через событие copy, а не navigator.clipboard.write: тот очищает HTML и выбрасывает xmlns:x, без которого Excel не читает x:num.
export function copyColumn(text: string, html?: string) {
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault()
    event.clipboardData?.setData('text/plain', text)
    if (html !== undefined) event.clipboardData?.setData('text/html', html)
  }
  document.addEventListener('copy', onCopy)
  try {
    return document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', onCopy)
  }
}

// Кнопка в заголовке: колонка в буфер по всем строкам по порядку, чтобы вставить в Excel столбцом.
export function CopyColumn({ label, text, html }: { label: string; text: () => string; html?: () => string }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => window.clearTimeout(timer)
  }, [copied])

  return <button type="button" className={copied ? 'copy-col copied' : 'copy-col'} onClick={() => { if (copyColumn(text(), html?.())) setCopied(true) }}
    title={copied ? 'Скопировано' : `Скопировать колонку «${label}» для вставки в Excel`} aria-label={`Скопировать колонку ${label}`}>
    <CopyIcon copied={copied} size={12} />
  </button>
}
