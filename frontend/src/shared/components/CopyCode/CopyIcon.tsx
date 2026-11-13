import { CheckIcon, CopyIcon as CopyGlyph } from '../icons'

// Значок кнопок копирования: «Копировать» из общего набора, после копирования — «Готово» (зелёная — через .copied).
export function CopyIcon({ copied, size = 14 }: { copied: boolean; size?: number }) {
  return copied ? <CheckIcon className="copy-icon" size={size} /> : <CopyGlyph className="copy-icon" size={size} />
}
