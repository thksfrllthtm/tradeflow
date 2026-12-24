import { useEffect, useId, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { TruckIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { importerShipmentsApi } from './importerShipmentsApi'
import { Cargo, SendError, Shipment, itemState, shipmentsApi } from './shipmentsApi'
import { dateText, newKey } from './stock/stockModel'

// Позиции окна отправки: строки (index — номер в таблице) и сколько кодов каждой уйдёт; unapplied и shipped — сколько
// выбранных строк с кодами не вошло: коды не нанесены (у логиста — всегда 0), уже отправлены целиком.
export type SendOf = { items: { index: number; sourceRow: number; count: number }[]; unapplied: number; shipped: number }

// Окно «Отправить логистике» для строки или выбранных строк: выбор логистики, одна передача на
// все позиции; ошибка — в окне, успех — onSent. Пока идёт отправка, окно не закрывается.
// Отказ 409 — на странице уже не то, что на сервере: склад и заказ перечитываются (onStale).
// toImporter — окно логиста «Отправить импортёру»: получатели — импортёры, передача — importerShipmentsApi; importerId —
// импортёр заказа: выбран заранее, если он есть в списке. Кодов у
// логиста меньше, чем в окне (409 с short), — количество уменьшается до остатка (строка без остатка убирается), ключ
// повтора — новый: состав другой.
// acting — сотрудник отправляет за клиента без входа: свои передачи он видит только по заказу.
// bills — передачи клиента (окно логистике): накладные выбранной логистике, ждущие приёмки, можно выбрать вместо новой —
// коды досылаются в неё (addItems); кроме накладных, где одну из этих строк логистика уже решила (сервер ответит 409). Ключа повтора у досылки нет: ответ потерян или 409 (повтор: коды уже в накладной) —
// накладная перечитывается, и если каждая строка в ней выросла на отправленное, это успех.
// title — хвост заголовка вместо «строка N» или «строк: N».
export function SendDialog({ fileId, items: initial, unapplied, shipped, title, toImporter, importerId, acting, bills, onClose, onSent, onStale }: SendOf & { fileId: number; title?: string; toImporter?: boolean; importerId?: number | null; acting?: boolean; bills?: Shipment[] | null; onClose: () => void; onSent: () => void; onStale?: () => void }) {
  const [cargos, setCargos] = useState<Cargo[] | null>(null)
  const [cargoId, setCargoId] = useState<number | null>(null)
  // Накладная, куда дослать (0 — новая); пропала из ждущих (перечитали передачи) — снова новая.
  const [billId, setBillId] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState(initial)
  const open = toImporter || cargoId === null ? [] : (bills ?? []).filter((bill) => bill.status === 'sent' && bill.cargoId === cargoId && !bill.cargoDeleted
    && !bill.items.some((row) => row.fileId === fileId && itemState(row, bill).status !== 'sent' && items.some((item) => item.sourceRow === row.sourceRow)))
  const target = open.some((bill) => bill.id === billId) ? billId : 0
  const name = useId()
  // Ключ повтора — один на окно: повтор после ошибки не создаст вторую передачу, если первая всё же дошла.
  const [key, setKey] = useState(newKey)
  useEffect(() => {
    let current = true
    ;(toImporter ? importerShipmentsApi.importers() : shipmentsApi.cargos()).then((list) => {
      if (!current) return
      setCargos(list)
      const own = toImporter && list.find((importer) => importer.id === importerId)
      if (own) setCargoId((was) => was ?? own.id)
    }, (reason) => { if (current) setLoadError(errorMessage(reason)) })
    return () => { current = false }
  }, [toImporter])
  async function send() {
    if (cargoId === null || items.length === 0) return
    setSending(true); setError('')
    const input = items.map(({ sourceRow, count }) => ({ fileId, sourceRow, count }))
    try {
      if (target) await shipmentsApi.addItems(target, input)
      else await (toImporter ? importerShipmentsApi.send(cargoId, input, key) : shipmentsApi.send(cargoId, input, key))
      onSent()
    } catch (reason) {
      // Ответ потерян (нет связи, 5xx) — передача могла создаться: найдена по ключу — это успех.
      const failure = reason as SendError
      const status = failure.status
      if (!target && (!status || status >= 500)) {
        const found = await (toImporter ? importerShipmentsApi.byKey(key) : acting ? shipmentsApi.byKey(key, fileId) : shipmentsApi.byKey(key)).catch(() => null)
        if (found) { onSent(); return }
      }
      if (target && (!status || status >= 500 || status === 409)) {
        const inBill = (list: Shipment[] | null | undefined, sourceRow: number) => (list?.find((bill) => bill.id === target)?.items ?? [])
          .reduce((sum, item) => item.fileId === fileId && item.sourceRow === sourceRow ? sum + item.count : sum, 0)
        const now = await (acting ? shipmentsApi.fileShipments(fileId) : shipmentsApi.shipments()).catch(() => null)
        if (now && input.every((item) => inBill(now, item.sourceRow) >= inBill(bills, item.sourceRow) + item.count)) { onSent(); return }
      }
      if (status === 409) onStale?.()
      if (toImporter && status === 409 && failure.short) {
        const left = new Map(failure.short.filter((item) => item.fileId === fileId).map((item) => [item.sourceRow, Math.max(0, item.stock)]))
        const next = items.flatMap((item) => {
          const stock = left.get(item.sourceRow)
          return stock === undefined || stock >= item.count ? [item] : stock > 0 ? [{ ...item, count: stock }] : []
        })
        // Нехватка не про эти строки (состав тот же) — ошибка сервера как есть.
        const changed = next.length !== items.length || next.some((item, at) => item.count !== items[at].count)
        if (changed) {
          setItems(next); setKey(newKey())
          setError(next.length === 0 ? 'Этих кодов у вас больше нет, отправлять нечего.' : 'Пока окно было открыто, кодов стало меньше. Мы уменьшили количество — проверьте его и отправьте снова.')
          setSending(false)
          return
        }
      }
      setError(errorMessage(reason)); setSending(false)
    }
  }
  const close = () => { if (!sending) onClose() }
  const count = items.reduce((sum, item) => sum + item.count, 0)
  const to = toImporter ? { dat: 'импортёру', nom: 'Импортёр', none: 'Нет импортёров' }
    : { dat: 'логистике', nom: 'Логистика', none: 'Нет логистики' }
  return <Modal title={`Отправить ${to.dat} · ${title ?? (initial.length === 1 ? `строка ${initial[0].index + 1}` : `строк: ${initial.length}`)}`} width={440} onClose={close}
    footer={<>
      <Button variant="secondary" disabled={sending} onClick={close}>Отмена</Button>
      <Button loading={sending} disabled={cargoId === null || items.length === 0} onClick={() => void send()}>Отправить</Button>
    </>}>
    {loadError ? <p className="mk-marks-note">{loadError}</p> : !cargos ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : cargos.length === 0 ? <p className="mk-marks-note">{to.none}</p>
      : <div className="mk-send">
        <p className="mk-marks-note">Уйдёт {formatRuNumber(count)} {plural(count, 'код', 'кода', 'кодов')}</p>
        {unapplied > 0 && <p className="mk-marks-note">Не войдут: {unapplied} — коды не нанесены</p>}
        {shipped > 0 && <p className="mk-marks-note">Не войдут: {shipped} — уже отправлены</p>}
        {/* Получатели — карточками: рамка, грузовик, выбранный — зелёный. */}
        <div className="mk-send-cargos" role="radiogroup" aria-labelledby={name + '-label'}>
          <span className="mk-send-label" id={name + '-label'}>{to.nom}</span>
          {cargos.map((cargo) => <label key={cargo.id} className={cargoId === cargo.id ? 'mk-send-cargo on' : 'mk-send-cargo'}>
            <input type="radio" name={name} checked={cargoId === cargo.id} disabled={sending} onChange={() => { setCargoId(cargo.id); setBillId(0) }} />
            <TruckIcon size={16} />
            <span>{cargo.name}</span>
          </label>)}
        </div>
        {open.length > 0 && <div className="mk-send-cargos" role="radiogroup" aria-labelledby={name + '-bill'}>
          <span className="mk-send-label" id={name + '-bill'}>Накладная</span>
          {[{ id: 0, text: 'Новая накладная' }, ...open.map((bill) => ({ id: bill.id, text: `Накладная № ${bill.id} от ${dateText(bill.createdAt)}` }))].map(({ id, text }) =>
            <label key={id} className={target === id ? 'mk-send-cargo on' : 'mk-send-cargo'}>
              <input type="radio" name={name + '-bill'} checked={target === id} disabled={sending} onChange={() => setBillId(id)} />
              <span>{text}</span>
            </label>)}
        </div>}
        {error && <Alert>{error}</Alert>}
      </div>}
  </Modal>
}
