import { ReactNode, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { User } from '@/shared/types/user'
import { RejectDialog } from './MarkingPage'
import { Shipment, ShipmentStatus, itemState, shipmentsApi } from './shipmentsApi'
import { partialLabel } from './stock/ShipmentBadge'
import '@/shared/styles/list-page.css'
import './MarkingStock.css'

const STATUS: Record<ShipmentStatus, { label: string; tone: string }> = {
  sent: { label: 'Ждёт приёмки', tone: 'warn' },
  accepted: { label: 'Принято', tone: 'ok' },
  rejected: { label: 'Отклонено', tone: 'error' },
}

// «14.12.2026, 10:01» по местному времени.
function dateTime(iso: string) {
  const date = new Date(iso)
  return `${date.toLocaleDateString('ru-RU')}, ${formatRuTime(date)}`
}

// Передачи кодов карго — общий список клиента и карго. counterpart — чьё имя в столбце: клиенту — карго, карго — клиента;
// actions — кнопки передачи (только у карго).
export function ShipmentsList({ shipments, loading, counterpart, actions }: { shipments: Shipment[]; loading: boolean; counterpart: 'cargo' | 'client'; actions?: (shipment: Shipment) => ReactNode }) {
  return <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
    <table className="sheet dir-table tall mks-table">
      <thead><tr>
        <th className="mks-date-col">Дата</th>
        <th className="mks-who-col">{counterpart === 'cargo' ? 'Логистика' : 'От кого'}</th>
        <th className="c-num">Кодов</th>
        <th>Состав</th>
        <th className="mks-state-col">Статус</th>
        {actions && <th className="mks-actions-col" aria-label="Действия" />}
      </tr></thead>
      <tbody>
        {shipments.length === 0 ? <EmptyRow colSpan={actions ? 6 : 5}>{loading ? 'Загружаем…' : 'Передач пока нет'}</EmptyRow>
          : shipments.map((shipment) => {
            const status = STATUS[shipment.status] ?? { label: shipment.status, tone: '' }
            return <tr key={shipment.id}>
              <td className="mks-date-col">{dateTime(shipment.createdAt)}</td>
              <td className="mks-who-col">{counterpart === 'cargo' ? shipment.cargoName : shipment.clientName}</td>
              <td className="c-num">{formatRuNumber(shipment.codeCount)}</td>
              <td>
                <ul className="mks-items">
                  {shipment.items.map((item) => <li key={`${item.fileId}:${item.sourceRow}`}>
                    <span>{item.name || '—'}{(item.article || item.sizes) && <span className="dir-none"> · {[item.article, item.sizes].filter(Boolean).join(' · ')}</span>}</span>
                    <b className="mks-item-count">{formatRuNumber(item.count)}</b>
                  </li>)}
                </ul>
              </td>
              <td className="mks-state-col">
                <span className={`badge ${status.tone}`}>{partialLabel(shipment.status, shipment.items) ?? status.label}</span>
                {shipment.status === 'rejected' && shipment.note && <span className="mks-sub">Причина: {shipment.note}</span>}
              </td>
              {actions && <td className="mks-actions-col">{actions(shipment)}</td>}
            </tr>
          })}
      </tbody>
    </table>
  </div>
}

// Карго: передачи кодов, которые ему отправили клиенты. Ждущую приёмки — принять или отклонить с причиной; принятую — скачать файлом;
// накладную для сверки при приёмке — у любой.
export function MarkingShipmentsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [shipments, setShipments] = useState<Shipment[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  // Передача, по которой идёт запрос (0 — нет), и та, для которой спрашиваем причину отказа.
  const [busy, setBusy] = useState(0)
  const [rejecting, setRejecting] = useState<Shipment | null>(null)

  const load = () => shipmentsApi.shipments()
    .then((list) => { setShipments(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))

  useEffect(() => { void load().finally(() => setLoading(false)) }, [])

  // Принять или отклонить и перечитать список (и при ошибке: передачу могли уже решить — 409).
  async function decide(shipment: Shipment, action: () => Promise<unknown>) {
    setBusy(shipment.id); setError('')
    try {
      await action()
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setBusy(0)
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="markingShipments" onLogout={onLogout} />
    <section className="directory-page mks-page">
      <PageHead title="Передачи" />
      {loadError && <Alert>{loadError}</Alert>}
      <ShipmentsList shipments={shipments} loading={loading} counterpart="client" actions={(shipment) => <>
        {/* «Принять» и «Отклонить» — все ещё не решённые строки; коды — когда принята хоть одна строка. */}
        {shipment.status === 'sent' && <div className="mks-actions">
          <Button size="sm" loading={busy === shipment.id} disabled={busy !== 0} onClick={() => void decide(shipment, () => shipmentsApi.accept(shipment.id))}>Принять</Button>
          <Button size="sm" variant="secondary" disabled={busy !== 0} onClick={() => setRejecting(shipment)}>Отклонить</Button>
        </div>}
        {(shipment.status === 'accepted' || shipment.items.some((item) => itemState(item, shipment).status === 'accepted')) && <a className="button-link" href={shipmentsApi.codesUrl(shipment.id)} download>Скачать коды</a>}
        <a className="button-link mks-waybill" href={shipmentsApi.waybillUrl(shipment.id)} download>Скачать накладную</a>
      </>} />
    </section>
    {rejecting && <RejectDialog title="Отклонить передачу" onCancel={() => setRejecting(null)}
      onReject={(note) => { const shipment = rejecting; setRejecting(null); void decide(shipment, () => shipmentsApi.reject(shipment.id, note)) }} />}
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}
