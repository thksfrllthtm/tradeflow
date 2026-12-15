import { formatRuTime } from '@/shared/lib/dates'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Shipment, ShipmentInput, StockRow } from '../shipmentsApi'

// «Склад» клиента без React: файлы из строк склада, итоги, группы, «вернулись после отказа», подписи с окончаниями.

// Строка заказа на складе — ключ выбора и индексов: «fileId:sourceRow».
export const stockKey = (row: Pick<StockRow, 'fileId' | 'sourceRow'>) => `${row.fileId}:${row.sourceRow}`

// Где коды: на складе → ждут приёмки → у карго.
export type CodeCounts = { stock: number; sent: number; accepted: number }

// Строка склада любой стороны: у карго — ещё клиент заказа (у клиента его нет).
export type SideRow = StockRow & { clientName?: string }

// Файл склада (заказ): его строки с кодами и суммы по ним; clientName — клиент заказа на складе карго.
export type StockFile = CodeCounts & { fileId: number; fileName: string; fileCreatedAt: string; clientName?: string; rows: StockRow[] }

const time = (iso: string | null | undefined) => (iso && Date.parse(iso)) || 0

// Файлы из строк склада (сервер отдаёт по строке на строку заказа), новые сверху; без даты — внизу,
// при равной дате — в порядке сервера.
export function stockFiles(rows: SideRow[]): StockFile[] {
  const files = new Map<number, StockFile>()
  for (const row of rows) {
    let file = files.get(row.fileId)
    if (!file) {
      file = { fileId: row.fileId, fileName: row.fileName, fileCreatedAt: row.fileCreatedAt, clientName: row.clientName, rows: [], stock: 0, sent: 0, accepted: 0 }
      files.set(row.fileId, file)
    }
    file.rows.push(row)
    file.stock += row.stock
    file.sent += row.sent
    file.accepted += row.accepted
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

// Группы: «Можно отправить» — на складе что-то есть, «Отправлено полностью» — на складе 0. Порядок — как у файлов.
export function stockGroups(files: StockFile[]) {
  return { ready: files.filter((file) => file.stock > 0), done: files.filter((file) => file.stock === 0) }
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

// Поиск файла по имени (на складе карго — и по клиенту) без учёта регистра.
export function fileMatches(file: StockFile, query: string) {
  const needle = query.trim().toLowerCase()
  return needle === '' || file.fileName.toLowerCase().includes(needle) || !!file.clientName?.toLowerCase().includes(needle)
}

// Подписи с числом: «1 код», «2 кода», «5 кодов».
export const codesText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'код', 'кода', 'кодов')}`
export const filesText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'файл', 'файла', 'файлов')}`
export const rowsText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'строка', 'строки', 'строк')}`
// «64 кода вернулись», «1 код вернулся».
export const returnedText = (count: number) => `${codesText(count)} ${plural(count, 'вернулся', 'вернулись', 'вернулись')}`

// Карго передачи; удалённый — «Имя (удалён)».
export const cargoLabel = (shipment: Pick<Shipment, 'cargoName' | 'cargoDeleted'>) => shipment.cargoDeleted ? `${shipment.cargoName} (удалён)` : shipment.cargoName

// Причина отказа в списках: слова карго — в кавычках («Не тот рейс»), причина системы («Карго удалён») — как есть.
export function reasonText(shipment: Pick<Shipment, 'note' | 'rejectedBySystem'>) {
  const note = shipment.note.trim()
  return !note || shipment.rejectedBySystem ? note : `«${note}»`
}

// Заголовок отказа системы: «Передача отклонена: карго удалён, 180 кодов вернулись на склад»; причины нет —
// «Передача отклонена, 180 кодов вернулись на склад». codes — сколько кодов вернулось.
export function systemRejectedTitle(shipment: Pick<Shipment, 'note'>, codes: number) {
  const note = shipment.note.trim()
  const back = `${returnedText(codes)} на склад`
  return note ? `Передача отклонена: ${note[0].toLowerCase()}${note.slice(1)}, ${back}` : `Передача отклонена, ${back}`
}

// Подпись состава передачи: все позиции из одного файла — его имя, из нескольких — «2 файла».
export function shipmentFiles(shipment: Shipment) {
  const names = new Map(shipment.items.map((item) => [item.fileId, item.fileName]))
  return names.size === 1 ? [...names.values()][0] : names.size > 1 ? filesText(names.size) : ''
}

// Отклонённая передача, позиции которой ещё не отправляли снова, а коды лежат на складе: codes — сколько кодов
// вернулось (по позициям min(count, stock)), items — набор для «Отправить снова» в том же количестве.
export type RejectedNotice = { shipment: Shipment; codes: number; items: ShipmentInput[] }

// «Вернулись после отказа». Позиция (fileId, sourceRow) отклонённой передачи R ещё не отправлена снова, если у строки
// сейчас stock > 0 и ни одна передача, созданная позже отказа R, её не содержит. Считается от времени отказа:
// передача, созданная между отправкой R и отказом, не в счёт. pending — ждущие действия, свежий отказ первым;
// returned — по файлам, сколько кодов вернулось после всех таких отказов (по строке — не больше её остатка).
// Обход линейный: индексы по строкам строятся один раз.
export function rejectedState(shipments: Shipment[], rows: StockRow[]) {
  const stock = new Map(rows.map((row) => [stockKey(row), row.stock]))
  // Когда строку отправляли последний раз (в любой передаче).
  const lastSent = new Map<string, number>()
  for (const shipment of shipments) {
    const created = time(shipment.createdAt)
    for (const item of shipment.items) {
      const key = stockKey(item)
      if ((lastSent.get(key) ?? -Infinity) < created) lastSent.set(key, created)
    }
  }

  const pending: (RejectedNotice & { decided: number })[] = []
  // Сумма count по ждущим отказам — по строке.
  const byRow = new Map<string, { fileId: number; count: number }>()
  for (const shipment of shipments) {
    if (shipment.status !== 'rejected') continue
    const decided = time(shipment.decidedAt ?? shipment.createdAt)
    const notice = { shipment, decided, codes: 0, items: [] as ShipmentInput[] }
    for (const item of shipment.items) {
      const key = stockKey(item)
      const left = stock.get(key) ?? 0
      if (left <= 0 || (lastSent.get(key) ?? -Infinity) > decided) continue
      const count = Math.min(item.count, left)
      notice.codes += count
      notice.items.push({ fileId: item.fileId, sourceRow: item.sourceRow, count })
      const sum = byRow.get(key)
      if (sum) sum.count += item.count
      else byRow.set(key, { fileId: item.fileId, count: item.count })
    }
    if (notice.items.length > 0) pending.push(notice)
  }
  pending.sort((a, b) => b.decided - a.decided)

  const returned = new Map<number, number>()
  for (const [key, { fileId, count }] of byRow) returned.set(fileId, (returned.get(fileId) ?? 0) + Math.min(count, stock.get(key) ?? 0))
  return { pending: pending.map(({ shipment, codes, items }): RejectedNotice => ({ shipment, codes, items })), returned }
}
