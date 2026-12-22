import { plural } from '@/shared/lib/plural'
import { MarkingFileSummary, MarkingRow } from './markingApi'
import { rowMatches } from './markingGroups'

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

type CargoOrder = Pick<MarkingFileSummary, 'rows' | 'accepted' | 'acceptedPart' | 'importer' | 'importerPart' | 'circulated' | 'circulatedPart' | 'handed' | 'handedPart'>

export function cargoStages(item: CargoOrder): OrderStage[] {
  return [item.accepted, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Подсказки этапов логистики — как у клиента: «Название: сделано из всего строк» и частично дошедшие.
export function cargoStageDetails(item: CargoOrder): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = [part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return cargoStages(item).map((stage, index) => [
    `${CARGO_STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Статус заказа у логистики: есть строки, ждущие её приёмки, — «Ждёт приёмки: N» (тон «Нужно действие»), иначе «Принято».
export const cargoBadge = (item: Pick<MarkingFileSummary, 'cargoWaiting'>): { tone: string; label: string } =>
  item.cargoWaiting > 0 ? { tone: 'warn', label: `Ждёт приёмки: ${item.cargoWaiting}` } : { tone: 'ok', label: 'Принято' }

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Подсказка каждого этапа: «Название: сделано из всего строк» и через « · » ненулевые подробности — возврат
// на доработку у «Модерировано», отклонённые у «Коды получены», частично дошедшие у этапов 6–10. Вопросы и замечания
// здесь не пишутся — они в колонке «Внимание».
export function stageDetails(item: Order & Pick<MarkingFileSummary, 'shippedPart' | 'acceptedPart' | 'importerPart' | 'circulatedPart' | 'handedPart'>): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = ['', orderReturned(item) ? 'возвращён на доработку' : '', '', item.rejected > 0 ? `отклонено: ${item.rejected}` : '', '',
    part(item.shippedPart), part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return orderStages(item).map((stage, index) => [
    `${STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Статус (он же вкладка), по приоритету: ждут ответа, есть замечания, отклонённые строки или возвращён на доработку
// (ждёт действий владельца) → все строки созданы, модерированы и получили коды (маркировки получены; «Коды создаются»
// и этапы 5–10 статус не меняют) → отправлено → в работе. Возвращённый не отправлен (sent = 0) — коды у него получены
// быть не могут, «Маркировки получены» он не перебивает; с отклонёнными строками заказ «Маркировки получены» не бывает.
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>): OrderStatus {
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
  item.sent === 0 && item.returnedAt === null && !(item.received > 0 && item.received + item.rejected >= item.rows)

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

// Плашки «Внимание» (tip — подсказка при наведении); пустой список — всё в порядке.
export function orderAttention(item: Pick<MarkingFileSummary, 'waiting' | 'ask' | 'remarks' | 'rejected' | 'aiSkipped'>): { label: string; tip?: string }[] {
  const result: { label: string; tip?: string }[] = []
  const waiting = waitingRows(item)
  if (waiting > 0) result.push({ label: `Ждут ответа: ${waiting}`, tip: `Ячеек без ответа: ${item.ask}` })
  if (item.remarks > 0) result.push({ label: `Замечаний: ${item.remarks}` })
  if (item.rejected > 0) result.push({ label: `Отклонено: ${item.rejected}`, tip: `Строк отклонено: ${item.rejected}` })
  if (item.aiSkipped) result.push({ label: 'ИИ не проверял', tip: 'ИИ был недоступен: заказ проверила только программа' })
  return result
}

// Поиск по клиенту заказа и имени файла без учёта регистра и ё/е; пустой запрос — все.
export function orderMatches(item: Pick<MarkingFileSummary, 'name' | 'clientName'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')
  const needle = norm(query.trim())
  return !needle || norm(item.clientName).includes(needle) || norm(item.name).includes(needle)
}

// Списки заказов импортера и администратора: «Мои» — создал или ведёт, «Свободные» — никем не взятые, «Все».
export type OrderScope = 'mine' | 'free' | 'all'

export function orderInScope(item: Pick<MarkingFileSummary, 'createdBy' | 'importerId' | 'free'>, scope: OrderScope, userId: number): boolean {
  if (scope === 'free') return item.free
  return scope === 'all' || item.createdBy === userId || item.importerId === userId
}

// Счётчики переключателя списков.
export function scopeCounts(items: Pick<MarkingFileSummary, 'createdBy' | 'importerId' | 'free'>[], userId: number): Record<OrderScope, number> {
  const count = (scope: OrderScope) => items.filter((item) => orderInScope(item, scope, userId)).length
  return { mine: count('mine'), free: count('free'), all: items.length }
}

// Сводные цифры по заказам выбранного списка: число заказов по статусам и сколько строк всего ждут ответа.
export function orderCounts(items: (Order & Pick<MarkingFileSummary, 'remarks'>)[]) {
  const counts: Record<OrderStatus | 'all' | 'waiting', number> = { all: items.length, action: 0, done: 0, moderation: 0, work: 0, waiting: 0 }
  for (const item of items) {
    counts[orderStatus(item)]++
    counts.waiting += waitingRows(item)
  }
  return counts
}
