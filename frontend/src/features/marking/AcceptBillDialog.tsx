import { useEffect, useMemo, useState } from 'react'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { errorMessage } from '@/shared/lib/errorMessage'
import { MissingRow } from './importerShipmentsApi'
import { MissingBoxesDialog } from './MissingBoxesDialog'
import { Shipment, ShipmentItem, itemState, shipmentsApi } from './shipmentsApi'
import { stockKey } from './stock/stockModel'

type Props = {
  // Накладные одного заказа (в составе — только его строки), любые статусы: окно берёт те, где есть ждущие строки.
  bills: Shipment[]
  initialId?: number
  // Накладная решена (accepted — принята хоть одна строка) — родитель перечитывает накладные.
  onDone: (bill: Shipment, result: 'accepted' | 'rejected') => void | Promise<void>
  // Запрос упал, но часть строк могла решиться — тоже перечитать.
  onChanged: () => Promise<void>
  // error — окно закрылось само после ошибки: ждущих строк больше нет, показать её негде.
  onClose: (error?: string) => void
}

const waitingRows = (bill: Shipment) => bill.items.filter((item) => itemState(item, bill).status === 'sent')
// Ждущий состав накладной: сменился — коробки загружаются заново.
const contentKey = (bill: Shipment) => JSON.stringify([bill.id, bill.changedAt, waitingRows(bill)])
const rowRef = ({ fileId, sourceRow, count }: ShipmentItem) => ({ fileId, sourceRow, count })

// Ответ сервера потерялся (нет status — сеть, 5xx) — решена ли накладная на самом деле: came приняты, lost отклонены.
// Узнать не удалось — false.
async function decidedAnyway(reason: unknown, id: number, came: ShipmentItem[], lost: ShipmentItem[]) {
  const { status } = reason as { status?: number }
  if (status !== undefined && status < 500) return false
  const bill = (await shipmentsApi.shipments().catch(() => [])).find((one) => one.id === id)
  const states = new Map(bill?.items.map((item) => [stockKey(item), itemState(item, bill).status]))
  return came.every((row) => states.get(stockKey(row)) === 'accepted') && lost.every((row) => states.get(stockKey(row)) === 'rejected')
}

// Приёмка накладной логистом одним окном: строки, где приехала хоть одна коробка, принимаются, остальные отклоняются — всегда
// строками этого заказа (без них сервер решил бы и строки других заказов). Ждущих накладных несколько — переключатель;
// решили одну — окно показывает следующую, ждущих больше нет — закрывается.
export function AcceptBillDialog({ bills, initialId, onDone, onChanged, onClose }: Props) {
  const [id, setId] = useState(initialId)
  // Накладная, которую решают: пока решение и перечитывание не закончены, окно открыто, даже когда ждущих уже нет, —
  // иначе страница под ним доступна, а новая ждущая накладная открыла бы его снова. null — запроса нет.
  const [deciding, setDeciding] = useState<Shipment | null>(null)
  const busy = deciding !== null
  // Ошибка и накладная, к которой она относится: окно могло само перейти на другую.
  const [error, setError] = useState<{ id: number; text: string } | null>(null)
  // Решённые здесь накладные (contentKey): перечитать их не удалось — ждущими уже не считаются.
  const [done, setDone] = useState<string[]>([])
  const waiting = bills.filter((bill) => waitingRows(bill).length > 0 && !done.includes(contentKey(bill)))
  const bill = waiting.find((one) => one.id === id) ?? waiting[0] ?? deciding
  const key = bill && contentKey(bill)
  // Массив новый, только когда сменился состав: родитель может собирать bills заново на каждой отрисовке.
  const rows = useMemo(() => bill ? waitingRows(bill) : [], [key])

  const over = !bill
  useEffect(() => { if (over) onClose(error?.text) }, [over])

  async function decide(missing: MissingRow[], note: string) {
    if (!bill) return
    const boxes = new Map(missing.map((row) => [stockKey(row), row.boxes]))
    const lost = rows.filter((row) => boxes.get(stockKey(row))?.length === 0)
    const came = rows.filter((row) => !lost.includes(row))
    setDeciding(bill); setError(null)
    try {
      try {
        if (came.length > 0) await shipmentsApi.accept(bill.id, came.map((row) => ({ ...rowRef(row), missingBoxes: boxes.get(stockKey(row)) })), came.some((row) => boxes.has(stockKey(row))) ? note : undefined)
        // Упал этот запрос после удачного первого — принятые строки уйдут из окна, остальные можно решить ещё раз.
        if (lost.length > 0) await shipmentsApi.reject(bill.id, note, lost.map(rowRef))
      } catch (reason) {
        if (!(await decidedAnyway(reason, bill.id, came, lost))) {
          setError({ id: bill.id, text: errorMessage(reason) })
          await onChanged()
          return
        }
      }
      await onDone(bill, came.length > 0 || bill.items.some((item) => itemState(item, bill).status === 'accepted') ? 'accepted' : 'rejected')
      setDone((prev) => [...prev, key])
    } finally {
      setDeciding(null)
    }
  }

  if (!bill) return null
  return <MissingBoxesDialog whole title={`Принять накладную № ${bill.id}`} shipmentId={bill.id} rows={rows} load={shipmentsApi.boxes}
    head={waiting.length > 1 && <Segmented role="radiogroup" label="Накладная" value={String(bill.id)} onChange={(value) => { setId(Number(value)); setError(null) }}
      options={waiting.map((one) => ({ value: String(one.id), label: `№ ${one.id}`, disabled: busy }))} />}
    busy={busy} error={!error ? '' : error.id === bill.id ? error.text : `Накладная № ${error.id}: ${error.text}`} onClose={() => onClose()} onAccept={(missing, note) => void decide(missing, note)} />
}
