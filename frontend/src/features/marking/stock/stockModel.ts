import { formatRuTime } from '@/shared/lib/dates'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import type { ImporterShipment, ReturnedCodes } from '../importerShipmentsApi'
import { Shipment, ShipmentItem, StockRow } from '../shipmentsApi'

// «Склад» без React: файлы из строк склада, итоги, группы, подписи с окончаниями.

// Строка заказа на складе — ключ выбора и индексов: «fileId:sourceRow».
export const stockKey = (row: Pick<StockRow, 'fileId' | 'sourceRow'>) => `${row.fileId}:${row.sourceRow}`

// Где коды: три остановки пути (что значит каждая — у стороны склада, stockSide).
export type CodeCounts = { stock: number; sent: number; accepted: number }

// Строка склада любой стороны: у импортёра — ещё клиент заказа; на «Передаче клиенту» — сколько кодов ждёт приёмки
// клиентом (waiting) и что он вернул (returned).
export type SideRow = StockRow & { clientName?: string; waiting?: number; returned?: ReturnedCodes | null }

// Файл склада (заказ): его строки с кодами и суммы по ним (waiting — ждут приёмки клиентом, returned — он вернул);
// clientName — клиент заказа на складе импортёра.
export type StockFile = CodeCounts & { waiting: number; returned: number; fileId: number; fileName: string; fileCreatedAt: string; clientName?: string; rows: StockRow[] }

const time = (iso: string | null | undefined) => (iso && Date.parse(iso)) || 0

// Файлы из строк склада (сервер отдаёт по строке на строку заказа), новые сверху; без даты — внизу,
// при равной дате — в порядке сервера.
export function stockFiles(rows: SideRow[]): StockFile[] {
  const files = new Map<number, StockFile>()
  for (const row of rows) {
    let file = files.get(row.fileId)
    if (!file) {
      file = { fileId: row.fileId, fileName: row.fileName, fileCreatedAt: row.fileCreatedAt, clientName: row.clientName, rows: [], stock: 0, sent: 0, accepted: 0, waiting: 0, returned: 0 }
      files.set(row.fileId, file)
    }
    file.rows.push(row)
    file.stock += row.stock
    file.sent += row.sent
    file.accepted += row.accepted
    file.waiting += row.waiting ?? 0
    file.returned += row.returned?.count ?? 0
  }
  return [...files.values()].sort((a, b) => time(b.fileCreatedAt) - time(a.fileCreatedAt))
}

// Итоги по всем файлам.
export function stockTotals(files: StockFile[]): CodeCounts {
  const totals = { stock: 0, sent: 0, accepted: 0 }
  for (const file of files) {
    totals.stock += file.stock
    totals.sent += file.sent
    totals.accepted += file.accepted
  }
  return totals
}

// Группы: «Можно отправить» — на складе что-то есть; на складе 0 — «Ждут приёмки» (waiting), если клиент ещё не решил,
// иначе «Отправлено полностью». Порядок — как у файлов.
export function stockGroups(files: StockFile[]) {
  const rest = files.filter((file) => file.stock === 0)
  return { ready: files.filter((file) => file.stock > 0), waiting: rest.filter((file) => file.waiting > 0), done: rest.filter((file) => file.waiting === 0) }
}

// «10.12.2026» по местному времени; нет даты — пусто.
export const dateText = (iso: string) => iso ? new Date(iso).toLocaleDateString('ru-RU') : ''
// «13.12.2026, 16:40» по местному времени.
export const dateTimeText = (iso: string | null) => iso ? `${dateText(iso)}, ${formatRuTime(new Date(iso))}` : ''

// Поиск строки файла по наименованию и артикулу без учёта регистра.
export function rowMatches(row: Pick<StockRow, 'name' | 'article'>, query: string) {
  const needle = query.trim().toLowerCase()
  return needle === '' || row.name.toLowerCase().includes(needle) || row.article.toLowerCase().includes(needle)
}

// Поиск файла по имени (на складе импортёра — и по клиенту) без учёта регистра.
export function fileMatches(file: StockFile, query: string) {
  const needle = query.trim().toLowerCase()
  return needle === '' || file.fileName.toLowerCase().includes(needle) || !!file.clientName?.toLowerCase().includes(needle)
}

// Подписи с числом: «1 код», «2 кода», «5 кодов».
export const codesText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'код', 'кода', 'кодов')}`
export const filesText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'файл', 'файла', 'файлов')}`
export const rowsText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'строка', 'строки', 'строк')}`

// «40 кодов ждут приёмки», «1 код ждёт приёмки»; нет — пусто.
export const waitingText = (count = 0) => count > 0 ? `${codesText(count)} ${plural(count, 'ждёт', 'ждут', 'ждут')} приёмки` : ''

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
