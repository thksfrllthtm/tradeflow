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

// Статус передачи бейджем — в «Передачах» и «Приёмке»; незнакомый статус — как есть, серым. label — своя подпись вместо обычной,
// tone — свой цвет: «Ждёт клиента» — серый, жёлтый — только там, где ход за зрителем.
export function ShipmentBadge({ status, items, label, tone }: { status: ShipmentStatus; items?: ShipmentItem[]; label?: string; tone?: string }) {
  const view = STATUS[status] ?? { label: status, tone: '', icon: ClockIcon }
  return <span className={`badge ${tone ?? view.tone}`}><view.icon size={14} />{label ?? partialLabel(status, items) ?? view.label}</span>
}
