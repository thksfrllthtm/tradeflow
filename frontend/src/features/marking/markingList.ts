import { plural } from '@/shared/lib/plural'
import type { CargoStockRow } from './importerShipmentsApi'
import { MarkingFileSummary, MarkingRow } from './markingApi'
import { rowMatches } from './markingGroups'
import { Shipment, itemState } from './shipmentsApi'

// Список заказов маркировок: десять этапов, статус и вкладка, внимание, поиск и сводные цифры — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'waiting' | 'sent' | 'processing' | 'received' | 'rejected' | 'returnedAt' | 'applied' | 'shipped' | 'accepted' | 'importer' | 'circulated' | 'handed'>

// Названия этапов — заголовки колонок и начало подсказок.
export const STAGE_TITLES = ['Создано заявок', 'Модерировано', 'Коды создаются', 'Коды получены', 'Коды нанесены', 'Отправлено логистике', 'Принято логистикой', 'У импортёра', 'Введено в оборот', 'У клиента']

export type OrderStage = { done: number; total: number }
export type OrderStatus = 'action' | 'done' | 'moderation' | 'work'

export const stageDone = (stage: OrderStage) => stage.total > 0 && stage.done >= stage.total

// Десять этапов «сделано/всего строк»; сделанное ограничено числом строк (рассинхрон не переполняет полоску).
// «Модерировано» — строки на обработке, с кодами и отклонённые (отклонённая модерацию прошла, с отказом);
// «Коды создаются» — накопительно, как остальные: на обработке и уже с кодами (с 2026-12-18; раньше — только на обработке); «Коды нанесены» — строки, коды которых
// владелец отметил нанесёнными (applied). Этапы 6–10 — строки, все коды которых в передачах логистике, приняты логистикой, приняты импортёром,
// введены в оборот, переданы клиенту.
export function orderStages(item: Order): OrderStage[] {
  return [item.ready, item.processing + item.received + item.rejected, item.processing + item.received, item.received, item.applied, item.shipped, item.accepted, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Логистике (cargo) — четыре этапа по её строкам: принято ею, у импортёра, введено в оборот, у клиента.
export const CARGO_STAGE_TITLES = ['Принято', 'У импортёра', 'Введено в оборот', 'У клиента']

type CargoStaged = Pick<MarkingFileSummary, 'rows' | 'accepted' | 'acceptedPart' | 'importer' | 'importerPart' | 'circulated' | 'circulatedPart' | 'handed' | 'handedPart'>

export function cargoStages(item: CargoStaged): OrderStage[] {
  return [item.accepted, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Подсказки этапов логистики — как у клиента: «Название: сделано из всего строк» и частично дошедшие.
export function cargoStageDetails(item: CargoStaged): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = [part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return cargoStages(item).map((stage, index) => [
    `${CARGO_STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Подсказка каждого этапа: «Название: сделано из всего строк» и через « · » ненулевые подробности — возврат
// на доработку у «Модерировано», отклонённые у «Коды получены», частично дошедшие у этапов 6–10. Вопросы и замечания
// здесь не пишутся — они в колонке «Внимание». foreign — чужой заказ клиента (см. orderStatus): без возврата.
export function stageDetails(item: Order & Pick<MarkingFileSummary, 'shippedPart' | 'acceptedPart' | 'importerPart' | 'circulatedPart' | 'handedPart'>, foreign = false): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = ['', !foreign && orderReturned(item) ? 'возвращён на доработку' : '', '', item.rejected > 0 ? `отклонено: ${item.rejected}` : '', '',
    part(item.shippedPart), part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return orderStages(item).map((stage, index) => [
    `${STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Маркировка у каждой строки получена или отклонена, хоть одна — получена.
const allMarked = (item: Pick<MarkingFileSummary, 'rows' | 'received' | 'rejected'>) => item.received > 0 && item.received + item.rejected >= item.rows

// Статус (он же вкладка), по приоритету: ждут ответа, есть замечания, отклонённые строки или возвращён на доработку
// (ждёт действий владельца) → все строки созданы, модерированы и получили коды (маркировки получены; «Коды создаются»
// и этапы 5–10 статус не меняют) → отправлено → в работе. Возвращённый не отправлен (sent = 0) — коды у него получены
// быть не могут, «Маркировки получены» он не перебивает; с отклонёнными строками заказ «Маркировки получены» не бывает.
// foreign — чужой заказ клиента (создал сотрудник): вопросы, замечания, возврат и отклонённые строки — работа сотрудников,
// «Нужно действие» у него не бывает.
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>, foreign = false): OrderStatus {
  if (foreign) return allMarked(item) ? 'done' : item.sent > 0 ? 'moderation' : 'work'
  if (orderReturned(item) || waitingRows(item) > 0 || item.remarks > 0 || item.rejected > 0) return 'action'
  const [ready, moderated, , received] = orderStages(item)
  if ([ready, moderated, received].every(stageDone)) return 'done'
  return item.sent > 0 ? 'moderation' : 'work'
}

export const STATUSES: Record<OrderStatus, { tone: string; label: string }> = {
  action: { tone: 'warn', label: 'Нужно действие' },
  done: { tone: 'ok', label: 'Маркировки получены' },
  moderation: { tone: 'info', label: 'На модерации' },
  work: { tone: 'info', label: 'В работе' },
}

// Черновик: не отправлен на модерацию, не возвращён на доработку и ещё не прошёл маркировку: заказ сотрудника получает
// коды и без отправки — у каждой строки маркировка или отказ, хоть одна маркировка (как для «Открыть клиенту»).
export const orderDraft = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent' | 'rows' | 'received' | 'rejected'>) =>
  item.sent === 0 && item.returnedAt === null && !allMarked(item)

// Плашка статуса: черновик — серая «Черновик» (вкладка — по orderStatus: с вопросами — «Нужно действие»); у возвращённого
// на доработку — «Возвращён на доработку» вместо «Нужно действие» (тон тот же).
export function orderBadge(item: Order & Pick<MarkingFileSummary, 'remarks'>): { tone: string; label: string } {
  if (orderDraft(item)) return { tone: '', label: 'Черновик' }
  const status = orderStatus(item)
  return status === 'action' && orderReturned(item) ? { tone: 'warn', label: 'Возвращён на доработку' } : STATUSES[status]
}

// Заказ для плашки статуса в шапке страницы файла — из её таблицы, по смыслу как строка списка с сервера (setRows и
// summaryProgress): waiting — строк с вопросом, ready — без (отправленный — все), sent — все строки после отправки,
// этапы — по статусам строк; remarks — неразобранных замечаний. Этапы 5–10 статус не меняют — 0.
export function pageOrder(rows: MarkingRow[], sent: boolean, returnedAt: string | null, remarks: number): Order & Pick<MarkingFileSummary, 'remarks'> {
  const stage = (name: MarkingRow['stage']) => rows.filter((row) => row.stage === name).length
  const waiting = rows.filter((row) => rowMatches(row, 'ask')).length
  return {
    rows: rows.length, ready: sent ? rows.length : rows.length - waiting, waiting, sent: sent ? rows.length : 0,
    processing: stage('processing'), received: stage('received'), rejected: stage('rejected'), returnedAt, remarks,
    applied: 0, shipped: 0, accepted: 0, importer: 0, circulated: 0, handed: 0,
  }
}

// Плашки «Внимание» (tip — подсказка при наведении); пустой список — всё в порядке. foreign — чужой заказ клиента
// (см. orderStatus): только отклонённые, для справки, какие строки без кодов.
export function orderAttention(item: Pick<MarkingFileSummary, 'waiting' | 'ask' | 'remarks' | 'rejected' | 'aiSkipped'>, foreign = false): { label: string; tip?: string }[] {
  const result: { label: string; tip?: string }[] = []
  const waiting = waitingRows(item)
  if (!foreign && waiting > 0) result.push({ label: `Ждут ответа: ${waiting}`, tip: `Ячеек без ответа: ${item.ask}` })
  if (!foreign && item.remarks > 0) result.push({ label: `Замечаний: ${item.remarks}` })
  if (item.rejected > 0) result.push({ label: `Отклонено: ${item.rejected}`, tip: `Строк отклонено: ${item.rejected}` })
  if (!foreign && item.aiSkipped) result.push({ label: 'ИИ не проверял', tip: 'ИИ был недоступен: заказ проверила только программа' })
  return result
}

// Поиск по клиенту заказа и имени файла без учёта регистра, ё/е и неразрывных пробелов; пустой запрос — все.
export function orderMatches(item: Pick<MarkingFileSummary, 'name' | 'clientName'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/\u00A0/g, ' ')
  const needle = norm(query.trim())
  return !needle || norm(item.clientName).includes(needle) || norm(item.name).includes(needle)
}

// Списки заказов импортера и администратора: «Мои» — создал, ведёт или держит его коды (holdsCodes), «Свободные» — никем не взятые, «Все».
export type OrderScope = 'mine' | 'free' | 'all'

export function orderInScope(item: Pick<MarkingFileSummary, 'createdBy' | 'importerId' | 'free' | 'holdsCodes'>, scope: OrderScope, userId: number): boolean {
  if (scope === 'free') return item.free
  return scope === 'all' || item.createdBy === userId || item.importerId === userId || item.holdsCodes
}

// Счётчики переключателя списков.
export function scopeCounts(items: Pick<MarkingFileSummary, 'createdBy' | 'importerId' | 'free' | 'holdsCodes'>[], userId: number): Record<OrderScope, number> {
  const count = (scope: OrderScope) => items.filter((item) => orderInScope(item, scope, userId)).length
  return { mine: count('mine'), free: count('free'), all: items.length }
}

// Сводные цифры по заказам выбранного списка: число заказов по статусам и сколько строк всего ждут ответа
// (строки чужих заказов клиента, isForeign, ждут не его).
export function orderCounts<T extends Order & Pick<MarkingFileSummary, 'remarks'>>(items: T[], isForeign: (item: T) => boolean = () => false) {
  const counts: Record<OrderStatus | 'all' | 'waiting', number> = { all: items.length, action: 0, done: 0, moderation: 0, work: 0, waiting: 0 }
  for (const item of items) {
    const foreign = isForeign(item)
    counts[orderStatus(item, foreign)]++
    if (!foreign) counts.waiting += waitingRows(item)
  }
  return counts
}

// Заказ в списке логиста. file — нет, если все его строки отклонены: такой заказ сервер в списке не отдаёт. bills — его
// накладные (новые сверху), в составе — только строки этого заказа; senders — отправители, кроме самого клиента.
// Числа — строк: rows — всего (и отклонённые), waiting — ждут приёмки, returned — вернул импортёр (они же в toSend),
// sent — ждут импортёра, accepted — принял импортёр. toSend — строки с кодами у логиста, count — кодов.
export type CargoOrder = {
  fileId: number; name: string; client: string; createdAt: string; file?: MarkingFileSummary
  bills: Shipment[]; senders: string[]
  rows: number; waiting: number; returned: number; sent: number; accepted: number; rejected: number
  toSend: { index: number; sourceRow: number; count: number }[]
}

// Заказы логиста из его списка заказов, накладных и склада: ждущие приёмки — первыми, дальше — как отдал сервер.
export function cargoOrders(files: MarkingFileSummary[], shipments: Shipment[], stock: CargoStockRow[]): CargoOrder[] {
  const known = new Map(files.map((file) => [file.id, file]))
  // Накладные (в составе — только строки заказа) и склад — по заказам.
  const billsOf = new Map<number, Shipment[]>(), stockOf = new Map<number, CargoStockRow[]>()
  const put = <T>(map: Map<number, T[]>, fileId: number, value: T) => map.set(fileId, map.get(fileId) ?? []).get(fileId)!.push(value)
  for (const bill of shipments) {
    const items = new Map<number, Shipment['items']>()
    for (const item of bill.items) put(items, item.fileId, item)
    for (const [fileId, own] of items) put(billsOf, fileId, { ...bill, items: own })
  }
  for (const row of stock) put(stockOf, row.fileId, row)
  const ids = new Set([...known.keys(), ...billsOf.keys()])
  const orders = [...ids].map((fileId): CargoOrder => {
    const file = known.get(fileId)
    const bills = billsOf.get(fileId) ?? []
    const items = bills.flatMap((bill) => bill.items)
    // Решения по строке в самой поздней накладной с ней; ждёт хоть в одной — ждёт.
    const last = new Map<number, { at: number; states: string[] }>()
    const waiting = new Set<number>()
    for (const bill of bills) for (const item of bill.items) {
      const { status } = itemState(item, bill), at = Date.parse(bill.createdAt), found = last.get(item.sourceRow)
      if (status === 'sent') waiting.add(item.sourceRow)
      if (!found || at > found.at) last.set(item.sourceRow, { at, states: [status] })
      else if (at === found.at) found.states.push(status)
    }
    const own = stockOf.get(fileId) ?? []
    const client = file ? file.clientName : items.find((item) => item.orderClient)?.orderClient || bills[0].clientName
    return {
      fileId, name: file?.name ?? items[0].fileName, client, createdAt: file?.createdAt ?? bills[0].createdAt, file, bills,
      senders: [...new Set(bills.map((bill) => bill.clientName))].filter((name) => name && name !== client),
      rows: Math.max(file?.rows ?? 0, last.size),
      waiting: waiting.size,
      returned: own.filter((row) => row.atCargo > 0 && row.returned).length,
      sent: own.filter((row) => row.sent > 0).length,
      accepted: own.filter((row) => row.accepted > 0).length,
      rejected: [...last].filter(([row, { states }]) => !waiting.has(row) && states.every((state) => state === 'rejected')).length,
      toSend: own.filter((row) => row.atCargo > 0).map((row, index) => ({ index, sourceRow: row.sourceRow, count: row.atCargo })),
    }
  })
  return [...orders.filter((order) => order.waiting > 0), ...orders.filter((order) => order.waiting === 0)]
}

// Вкладки списка логиста: «Принять», «Отправить импортёру», «Отправлено», «Отклонено», «Все».
export type CargoTab = 'take' | 'send' | 'gone' | 'rejected' | 'all'

export function inCargoTab(order: CargoOrder, tab: CargoTab): boolean {
  if (tab === 'take') return order.waiting > 0
  if (tab === 'send') return order.toSend.length > 0
  if (tab === 'gone') return order.sent > 0 || order.accepted > 0
  return tab === 'all' || order.rejected > 0
}

// Следующее действие логиста с заказом; на вкладках «Отправлено» и «Отклонено» его нет.
export function cargoAction(order: CargoOrder, tab: CargoTab): 'take' | 'send' | null {
  if (tab === 'gone' || tab === 'rejected') return null
  return order.waiting > 0 && tab !== 'send' ? 'take' : order.toSend.length > 0 ? 'send' : null
}

// Плашка статуса — первое, что есть у заказа, по порядку; не у всех его строк — «: N». На вкладке «Отправить импортёру»
// ждущие приёмки не в счёт, на «Отправлено» — только с «Отправлено импортёру», на «Отклонено» — всегда «Отклонено».
export function cargoState(order: CargoOrder, tab: CargoTab): { tone: string; label: string } {
  const circulated = order.file?.circulated ?? 0, handed = order.file?.handed ?? 0
  const rejected = { count: order.rejected, tone: 'error', label: 'Отклонено' }
  const { count, tone, label } = (tab === 'rejected' ? [rejected] : [
    { count: tab === 'send' ? 0 : order.waiting, tone: 'warn', label: 'Ждёт приёмки' },
    { count: order.returned, tone: 'error', label: 'Вернул импортёр' },
    { count: order.toSend.length, tone: 'ok', label: 'Принято' },
    { count: order.sent, tone: 'ok', label: 'Отправлено импортёру' },
    { count: order.accepted - circulated, tone: 'ok', label: 'У импортёра' },
    { count: circulated - handed, tone: 'ok', label: 'Введено в оборот' },
    { count: handed, tone: 'ok', label: 'У клиента' },
    rejected,
  ].slice(tab === 'gone' ? 3 : 0)).find((state) => state.count > 0) ?? { count: order.rows, tone: 'ok', label: 'Принято' }
  return { tone, label: count < order.rows ? `${label}: ${count}` : label }
}

// Поиск логиста: клиент, отправитель, файл, № накладной, артикул и код коробки — строки (15271-003) или одной коробки
// (15271-003-002).
export function cargoMatches(order: CargoOrder, query: string): boolean {
  const items = order.bills.flatMap((bill) => bill.items)
  const box = query.trim().toLowerCase()
  return items.some((item) => item.boxCode && box.startsWith(`${item.boxCode.toLowerCase()}-`)) || orderMatches({
    clientName: [order.client, ...order.senders].join('\n'),
    name: [order.name, ...order.bills.flatMap((bill) => [`№ ${bill.id}`, `№${bill.id}`]), ...items.flatMap((item) => [item.article, item.boxCode ?? ''])].join('\n'),
  }, query)
}
