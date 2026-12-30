import { formatRuTime } from '@/shared/lib/dates'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import type { ImporterShipment, ReturnedCodes } from '../importerShipmentsApi'
import { Shipment, ShipmentItem, StockRow } from '../shipmentsApi'

// Коды и накладные маркировок без React: ключи, даты, подписи с окончаниями.

// Новый ключ запроса. randomUUID есть только на https и localhost — иначе те же 128 бит из getRandomValues.
export const newKey = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')

// Строка заказа — ключ для Map и списков: «fileId:sourceRow».
export const stockKey = (row: Pick<StockRow, 'fileId' | 'sourceRow'>) => `${row.fileId}:${row.sourceRow}`

// «10.12.2026» по местному времени; нет даты — пусто.
export const dateText = (iso: string) => iso ? new Date(iso).toLocaleDateString('ru-RU') : ''
// «13.12.2026, 16:40» по местному времени.
export const dateTimeText = (iso: string | null) => iso ? `${dateText(iso)}, ${formatRuTime(new Date(iso))}` : ''

// Подписи с числом: «1 код», «2 кода», «5 кодов».
export const codesText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'код', 'кода', 'кодов')}`
export const rowsText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'строка', 'строки', 'строк')}`
// Номера накладных (bills — через «, »): «накладная № 20588», «накладные № 20588, 20589»; to — кому: «накладная импортёру № 20588».
export const billNote = (bills: string, to = '') => `${bills.includes(',') ? 'накладные' : 'накладная'}${to && ` ${to}`} № ${bills}`

// Кодов у позиции передачи: «120», приехало не всё — принято из отправленных: «108 из 120».
export const itemCountText = (item: ShipmentItem) => item.missing ? `${formatRuNumber(item.count - item.missing)} из ${formatRuNumber(item.count)}` : formatRuNumber(item.count)
// Недостача позиции: какие коробки не приехали (не известны — сколько кодов) и причина; приехало всё — пусто.
export function missingText(item: ShipmentItem) {
  if (!item.missing) return ''
  const what = item.missingBoxes?.length ? item.missingBoxes.join(', ') : `${formatRuNumber(item.missing)} ${plural(item.missing, 'кода', 'кодов', 'кодов')}`
  const note = item.note?.trim()
  return `Приехало не всё: нет ${what}.${note ? ` Причина: «${note}»` : ''}`
}

// Что и почему вернул получатель (who): логисту — импортёр, импортёру — клиент (или система).
export function returnedText({ boxes, count, note: raw, bySystem }: ReturnedCodes, who = 'Импортёр') {
  const note = raw.trim()
  if (bySystem) return `Отклонила система${note && `: ${note}`}`
  return `${boxes?.length ? `${who} не получил: ${boxes.join(', ')}` : `${who} вернул ${codesText(count)}`}.${note && ` Причина: «${note}»`}`
}

// Карго и импортёр передачи; удалённый — «Имя (удалён)».
const nameLabel = (name: string, deleted: boolean) => deleted ? `${name} (удалён)` : name
export const cargoLabel = (shipment: Pick<Shipment, 'cargoName' | 'cargoDeleted'>) => nameLabel(shipment.cargoName, shipment.cargoDeleted)
export const importerLabel = (shipment: Pick<ImporterShipment, 'importerName' | 'importerDeleted'>) => nameLabel(shipment.importerName, shipment.importerDeleted)

// Причина отказа в списках: слова логиста — в кавычках («Не тот рейс»), причина системы («Логистика удалена») — как есть.
export function reasonText(shipment: Pick<Shipment, 'note' | 'rejectedBySystem'>) {
  const note = shipment.note.trim()
  return !note || shipment.rejectedBySystem ? note : `«${note}»`
}
