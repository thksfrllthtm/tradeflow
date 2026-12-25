import { Fragment, useEffect, useId, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { BoxIcon, CloseIcon, TruckIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { rowRangeParts } from '@/shared/lib/rowRangeParts'
import { importerShipmentsApi } from './importerShipmentsApi'
import { Cargo, SendError, Shipment, itemState, shipmentsApi } from './shipmentsApi'
import { dateText, newKey } from './stock/stockModel'

// Позиции окна отправки: строки (index — место в таблице заказа, с нуля; из списка заказов не известно) и сколько кодов
// каждой уйдёт; unapplied и shipped — index выбранных строк с кодами, которые не вошли: коды не нанесены (у логиста таких
// нет), уже отправлены целиком.
export type SendOf = { items: { index?: number; sourceRow: number; count: number }[]; unapplied?: number[]; shipped?: number[] }

// Получатель «без логистики» среди карточек (id логистики — больше нуля).
const DIRECT = 0

// Номера строк, как в столбце «№»: «1, 4–9».
const rowNumbers = (indexes: number[]) => rowRangeParts(indexes.map((index) => index + 1)).map(({ label }) => label).join(', ')

// «Отправятся строки 1, 3 (6 кодов)»; места строк не известны — «Отправятся 2 строки (6 кодов)».
function sendsText(items: SendOf['items']) {
  const indexes = items.flatMap(({ index }) => index ?? []), n = items.length
  const count = items.reduce((sum, item) => sum + item.count, 0)
  const rows = indexes.length === n ? `${n === 1 ? 'строка' : 'строки'} ${rowNumbers(indexes)}` : `${formatRuNumber(n)} ${plural(n, 'строка', 'строки', 'строк')}`
  return `${n === 1 ? 'Отправится' : 'Отправятся'} ${rows} (${formatRuNumber(count)} ${plural(count, 'код', 'кода', 'кодов')})`
}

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
// direct — импортёр в своём заказе: можно и без логистики, сразу в свою приёмку.
export function SendDialog({ fileId, items: initial, unapplied = [], shipped = [], toImporter, importerId, acting, direct, bills, onClose, onSent, onStale }: SendOf & { fileId: number; toImporter?: boolean; importerId?: number | null; acting?: boolean; direct?: boolean; bills?: Shipment[] | null; onClose: () => void; onSent: () => void; onStale?: () => void }) {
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
      else await (toImporter ? importerShipmentsApi.send(cargoId, input, key) : cargoId === DIRECT ? shipmentsApi.sendDirect(input, key) : shipmentsApi.send(cargoId, input, key))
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
  // Получатели одним списком: у импортёра в своём заказе последний — он сам.
  const places = cargos && (direct ? [...cargos, { id: DIRECT, name: 'Себе, без логистики' }] : cargos)
  return <Modal title={toImporter ? 'Отправить импортёру' : direct ? 'Отправить коды' : 'Отправить логистике'} width={440} onClose={close}
    footer={<>
      <Button variant="secondary" icon={<CloseIcon />} disabled={sending} onClick={close}>Отмена</Button>
      <Button icon={<TruckIcon />} loading={sending} disabled={cargoId === null || items.length === 0} onClick={() => void send()}>Отправить</Button>
    </>}>
    {loadError ? <p className="mk-marks-note">{loadError}</p> : !places ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : places.length === 0 ? <p className="mk-marks-note">{toImporter ? 'Нет импортёров' : 'Нет логистики'}</p>
      : <div className="mk-send">
        {items.length > 0 && <p className="mk-send-what">{sendsText(items)}</p>}
        {(shipped.length > 0 || unapplied.length > 0) && <div>
          {shipped.length > 0 && <p className="mk-marks-note">{shipped.length === 1 ? 'Строка' : 'Строки'} {rowNumbers(shipped)} уже {shipped.length === 1 ? 'отправлена' : 'отправлены'}</p>}
          {unapplied.length > 0 && <p className="mk-marks-note">{unapplied.length === 1 ? 'Строка' : 'Строки'} {rowNumbers(unapplied)}: сначала отметьте «Коды нанесены»</p>}
        </div>}
        {/* Получатели — карточками: рамка, грузовик, выбранный — зелёный. */}
        <div className="mk-send-cargos" role="radiogroup" aria-labelledby={name + '-to'}>
          <span className="mk-send-label" id={name + '-to'}>Кому</span>
          {places.map((cargo) => <Fragment key={cargo.id}>
            {cargo.id === DIRECT && places.length > 1 && <span className="mk-send-or">или</span>}
            <label className={cargoId === cargo.id ? 'mk-send-cargo on' : 'mk-send-cargo'}>
              <input type="radio" name={name} checked={cargoId === cargo.id} disabled={sending} onChange={() => { setCargoId(cargo.id); setBillId(0) }} />
              {cargo.id === DIRECT ? <BoxIcon size={16} /> : <TruckIcon size={16} />}
              <span>{cargo.name}{cargo.id === DIRECT && <small>Товар сразу будет принят у вас</small>}</span>
            </label>
          </Fragment>)}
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
