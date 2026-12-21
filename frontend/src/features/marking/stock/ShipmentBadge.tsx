import { CheckIcon, ClockIcon, CloseIcon } from '@/shared/components/icons'
import { ShipmentItem, ShipmentStatus } from '../shipmentsApi'

const STATUS: Record<ShipmentStatus, { label: string; tone: string; icon: typeof CheckIcon }> = {
  sent: { label: 'Ждёт приёмки', tone: 'warn', icon: ClockIcon },
  accepted: { label: 'Принято', tone: 'ok', icon: CheckIcon },
  rejected: { label: 'Отклонено', tone: 'error', icon: CloseIcon },
}

// Приёмка по строкам: ждёт, но часть строк решена — «Принимается N/M»; принята с отклонёнными строками или недостачей — «Принято
// частично»; иначе — null (подпись статуса). Строка без своего статуса — как вся передача.
export function partialLabel(status: ShipmentStatus, items: ShipmentItem[] = []) {
  const states = items.map((item) => item.status || status)
  const decided = states.filter((state) => state !== 'sent').length
  if (status === 'sent' && decided > 0) return `Принимается ${decided}/${states.length}`
  if (status === 'accepted' && (states.includes('rejected') || items.some((item) => item.missing))) return 'Принято частично'
  return null
}

// Статус передачи бейджем — на «Складе» и в «Передачах»; незнакомый статус — как есть, серым.
export function ShipmentBadge({ status, items }: { status: ShipmentStatus; items?: ShipmentItem[] }) {
  const view = STATUS[status] ?? { label: status, tone: '', icon: ClockIcon }
  return <span className={`badge ${view.tone}`}><view.icon size={14} />{partialLabel(status, items) ?? view.label}</span>
}
