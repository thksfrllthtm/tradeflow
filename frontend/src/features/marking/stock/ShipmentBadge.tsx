import { CheckIcon, ClockIcon, CloseIcon } from '@/shared/components/icons'
import { ShipmentStatus } from '../shipmentsApi'

const STATUS: Record<ShipmentStatus, { label: string; tone: string; icon: typeof CheckIcon }> = {
  sent: { label: 'Ждёт приёмки', tone: 'warn', icon: ClockIcon },
  accepted: { label: 'Принято', tone: 'ok', icon: CheckIcon },
  rejected: { label: 'Отклонено', tone: 'error', icon: CloseIcon },
}

// Статус передачи бейджем — на «Складе» и в «Передачах»; незнакомый статус — как есть, серым.
export function ShipmentBadge({ status }: { status: ShipmentStatus }) {
  const view = STATUS[status] ?? { label: status, tone: '', icon: ClockIcon }
  return <span className={`badge ${view.tone}`}><view.icon size={14} />{view.label}</span>
}
