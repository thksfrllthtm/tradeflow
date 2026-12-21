import { ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { RejectDialog } from '../MarkingPage'
import { MissingBoxesDialog } from '../MissingBoxesDialog'
import { MissingRow } from '../importerShipmentsApi'
import { Bill, RowBoxes, ShipmentItem, ShipmentStatus, itemState } from '../shipmentsApi'
import { ShipmentBadge, partialLabel } from './ShipmentBadge'
import { codesText, dateTimeText, itemCountText, missingText } from './stockModel'
import './Stock.css'

// Кто решает передачу: запросы получателя (импортёра или клиента) и кому возвращаются непринятые коды («логистике»,
// «импортёру»).
export type DecisionSide = {
  api: {
    accept: (id: number, count: number, missing?: MissingRow[], note?: string) => Promise<unknown>
    reject: (id: number, note: string, count: number) => Promise<unknown>
    boxes: (id: number) => Promise<RowBoxes[]>
  }
  back: string
}

const decisionText = (status: ShipmentStatus, back: string) =>
  status === 'sent' ? 'Примите передачу или отклоните её с причиной.' : status === 'accepted' ? 'Коды у вас.' : `Коды вернулись ${back}.`

// Решение получателя (импортёра или клиента) по передаче: текст, у ждущей — «Принять», «Отклонить» (с причиной) и «Приехало не всё» (окно коробок). После запроса — и при ошибке:
// передачу могли уже решить (409) — передачи перечитываются. Ошибка живёт на странице (setError): получатель мог уйти в список,
// а отправитель — забрать передачу. Окна закрываются только после ответа «готово»: при ошибке введённое остаётся в них.
// Передача решилась на глазах — кнопок больше нет: фокус на карточку, итог — диктору.
export function TransferDecision({ side: { api, back }, shipment, locked, reload, error, setError }: { side: DecisionSide; shipment: Bill; locked: boolean; reload: () => Promise<void>; error: string; setError: (text: string) => void }) {
  const [busy, setBusy] = useState<'accept' | 'reject' | 'missing' | ''>('')
  const [rejecting, setRejecting] = useState(false)
  const [missing, setMissing] = useState(false)
  const [shown] = useState(shipment.status)
  const text = useRef<HTMLParagraphElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const decided = shown === 'sent' && shipment.status !== 'sent'
  // Передачу решили, пока окно открыто (409), — окна больше нет, ошибка — в плашке.
  const missingOpen = missing && shipment.status === 'sent'
  const partial = shipment.status === 'accepted' && partialLabel(shipment.status, shipment.items) !== null

  useEffect(() => {
    if (!decided) return
    const card = text.current?.closest<HTMLElement>('.stk-tr-detail')
    const active = document.activeElement
    // Фокус был на исчезнувшей кнопке или в карточке; ушёл в другое место — не отнимаем.
    if (card && (!active || active === document.body || !active.isConnected || card.contains(active))) card.focus()
  }, [decided])

  async function decide(kind: 'accept' | 'reject' | 'missing', action: () => Promise<unknown>) {
    setBusy(kind)
    setError('')
    try {
      await action()
      if (alive.current) { setRejecting(false); setMissing(false) }
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await reload()
    if (alive.current) setBusy('')
  }

  return <>
    <p className="stk-tr-text" ref={text}>{partial ? `Принятые коды у вас, остальные вернулись ${back}.` : decisionText(shipment.status, back)}</p>
    <p className="sr-only" role="status">{decided ? (shipment.status === 'accepted' ? 'Передача принята' : 'Передача отклонена') : ''}</p>
    {shipment.status === 'sent' && <div className="stk-tr-actions">
      <Button loading={busy === 'accept'} disabled={locked || busy !== ''} onClick={() => void decide('accept', () => api.accept(shipment.id, shipment.codeCount))}>Принять</Button>
      <Button variant="secondary" loading={busy === 'reject'} disabled={locked || busy !== ''} onClick={() => setRejecting(true)}>Отклонить</Button>
      <Button variant="secondary" disabled={locked || busy !== ''} onClick={() => { setError(''); setMissing(true) }}>Приехало не всё</Button>
    </div>}
    {/* Передачу решили, пока окно открыто (409), — окна больше нет. */}
    {rejecting && shipment.status === 'sent' && <RejectDialog title="Отклонить передачу" busy={busy === 'reject'} onCancel={() => { if (!busy) setRejecting(false) }}
      onReject={(note) => void decide('reject', () => api.reject(shipment.id, note, shipment.codeCount))} />}
    {missingOpen && <MissingBoxesDialog title="Приехало не всё" shipmentId={shipment.id} rows={shipment.items} load={api.boxes} busy={busy !== ''} error={error} onClose={() => { setMissing(false); setError('') }}
      onAccept={(rows, note) => void decide('missing', () => api.accept(shipment.id, shipment.codeCount, rows, note))} />}
    {error && !missingOpen && <Toast onClose={() => setError('')}>{error}</Toast>}
  </>
}

// Позиции по файлам в порядке позиций; одинаковые товары не объединяются.
function byFiles(items: ShipmentItem[]) {
  const files = new Map<number, { name: string; items: { item: ShipmentItem; index: number }[] }>()
  items.forEach((item, index) => {
    const file = files.get(item.fileId) ?? { name: item.fileName, items: [] }
    file.items.push({ item, index })
    files.set(item.fileId, file)
  })
  return [...files.entries()]
}

// Что не так с позицией передачи, решённой не целиком: приехало не всё или строку отклонили; отклонена вся передача — причина сверху.
function itemNote(item: ShipmentItem, shipment: Bill) {
  const state = itemState(item, shipment)
  if (shipment.status === 'rejected' || state.status !== 'rejected') return missingText(item)
  const note = state.note.trim()
  return `Отклонено${!note ? '' : state.bySystem ? `. Отклонила система: ${note}` : `. Причина: «${note}»`}`
}

// Подробности передачи: label — другая сторона, children — что сказать и что можно сделать (логисту — ничего: решает он в заказе). Карточка принимает фокус после решения.
export function TransferDetails({ shipment, label, children }: { shipment: Bill; label: string; children?: ReactNode }) {
  const decided = shipment.status === 'sent' ? '' : dateTimeText(shipment.decidedAt)
  const changed = dateTimeText(shipment.changedAt ?? null)
  const note = shipment.status === 'rejected' ? shipment.note.trim() : ''
  return <section className="card stk-tr-detail" aria-label="Передача" tabIndex={-1}>
    <ShipmentBadge status={shipment.status} items={shipment.items} />
    <h2 className="stk-tr-title">{codesText(shipment.codeCount)}, {label}</h2>
    <ol className="stk-tr-time">
      <li><span className="stk-tr-mark"><span className="stk-tr-dot" />{(changed || decided) && <span className="stk-tr-line" />}</span><span><b>Отправлена</b> {dateTimeText(shipment.createdAt)}</span></li>
      {changed && <li><span className="stk-tr-mark"><span className="stk-tr-dot" />{decided && <span className="stk-tr-line" />}</span><span><b>Изменена</b> {changed}</span></li>}
      {decided && <li><span className="stk-tr-mark"><span className={`stk-tr-dot ${shipment.status}`} /></span><span><b>{shipment.status === 'rejected' ? 'Отклонена' : 'Принята'}</b> {decided}</span></li>}
    </ol>
    {note && <div className="stk-tr-reason"><p className="stk-tr-reason-title">Причина отказа</p><p>{note}</p></div>}
    {children}
    <div className="stk-tr-items">
      <h3>Состав</h3>
      {byFiles(shipment.items).map(([fileId, file]) => <div key={fileId} className="stk-tr-file">
        <p className="stk-tr-file-name" title={file.name}>{file.name}</p>
        <table className="stk-tr-item-table" aria-label={`Состав: ${file.name}`}>
          <colgroup><col /><col className="stk-tr-col-sizes" /><col className="stk-tr-col-count" /></colgroup>
          <thead><tr><th scope="col">Товар</th><th scope="col">Размеры</th><th scope="col" className="stk-num">Кодов</th></tr></thead>
          <tbody>
            {file.items.map(({ item, index }) => {
              const remark = itemNote(item, shipment)
              return <tr key={index}>
              <th scope="row">
                <span className="stk-item-name" title={item.name}>{item.name}</span>
                {item.article && <span className="stk-item-article" title={item.article}>{item.article}</span>}
                {remark && <p className="stk-tr-note">{remark}</p>}
              </th>
              <td className="stk-tr-sizes">{item.sizes}</td>
              <td className="stk-num stk-tr-codes">{itemCountText(item)}</td>
            </tr>})}
          </tbody>
        </table>
      </div>)}
    </div>
  </section>
}
