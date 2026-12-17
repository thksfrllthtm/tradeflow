import { plural } from '@/shared/lib/plural'
import { MarkingFileSummary } from './markingApi'

// Список заказов маркировок: шесть этапов, статус и вкладка, внимание, поиск и сводные цифры — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'waiting' | 'sent' | 'processing' | 'received' | 'rejected' | 'returnedAt' | 'shipped' | 'importer' | 'handed'>

// Названия этапов — для подписи под полосой «Ход работы» и подсказок у отрезков.
export const STAGE_TITLES = ['1. Заполнено', '2. На модерации', '3. Маркировки получены', '4. Отправлено карго', '5. Получено импортёром', '6. Передано клиенту']

export type OrderStage = { done: number; total: number }
export type OrderStatus = 'action' | 'done' | 'moderation' | 'work'

export const stageDone = (stage: OrderStage) => stage.total > 0 && stage.done >= stage.total

// Шесть этапов «сделано/всего строк»; сделанное ограничено сверху числом строк (рассинхрон не переполняет полоску).
// Строка со статусом третьего этапа этап 2 прошла: заказ сотрудника на модерацию не отправляется (sent = 0).
// Этапы 4–6 — строки, все коды которых в передачах карго, приняты импортёром, переданы клиенту.
export function orderStages(item: Order): OrderStage[] {
  return [item.ready, Math.max(item.sent, item.processing + item.received + item.rejected), item.received, item.shipped, item.importer, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Текущий этап — первый незавершённый (индекс 0–5); все пройдены — число этапов (6).
export function currentStage(stages: OrderStage[]): number {
  const index = stages.findIndex((stage) => !stageDone(stage))
  return index === -1 ? stages.length : index
}

// Этап для подписи под полосой: первый, что ждёт действия человека (непустая подпись в alerts), иначе текущий;
// все пройдены — последний.
export function captionStage(stages: OrderStage[], alerts: string[]): number {
  const alert = alerts.findIndex(Boolean)
  return alert !== -1 ? alert : Math.min(currentStage(stages), stages.length - 1)
}

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Что в этапе ждёт действия человека — этап жёлтый с этой подписью ('' — ничего): строки с вопросами, неразобранные
// замечания проверки, возврат с модерации. Вопросы и замечания — одной строкой через « · »: у отправленного заказа
// они ждут импортера — этап 3, у неотправленного — этап 1; возврат — этап 2.
export function stageAlerts(item: Order & Pick<MarkingFileSummary, 'remarks'>): string[] {
  const waiting = waitingRows(item)
  const questions = waiting > 0 ? `ждут ответа: ${waiting}` : ''
  const remarks = item.remarks > 0 ? `замечаний: ${item.remarks}` : ''
  const issues = [questions, remarks].filter(Boolean).join(' · ')
  if (item.sent > 0) return ['', '', issues, '', '', '']
  return [issues, orderReturned(item) ? 'возвращён' : '', '', '', '', '']
}

// Подпись этапа 3 «на обработке: N» — строк, которые сотрудник взял в обработку; этап она не красит (ждёт сотрудника).
export const processingNote = (item: Pick<MarkingFileSummary, 'processing'>) => item.processing > 0 ? `на обработке: ${item.processing}` : ''

// Подробная подпись каждого этапа (подсказка и подпись отрезка): «Название: сделано из всего строк» и через « · »
// ненулевые подробности — подпись внимания этапа (stageAlerts), на обработке и отклонено у этапа 3, частично
// дошедшие у этапов 4–6. Числа «сделано» — из orderStages.
export function stageDetails(item: Order & Pick<MarkingFileSummary, 'remarks' | 'shippedPart' | 'importerPart' | 'handedPart'>): string[] {
  const alerts = stageAlerts(item)
  const extra = [
    [alerts[0]],
    [alerts[1] && 'возвращён на доработку'],
    [processingNote(item), item.rejected > 0 ? `отклонено: ${item.rejected}` : '', alerts[2]],
    [item.shippedPart > 0 ? `частично: ${item.shippedPart}` : ''],
    [item.importerPart > 0 ? `частично: ${item.importerPart}` : ''],
    [item.handedPart > 0 ? `частично: ${item.handedPart}` : ''],
  ]
  return orderStages(item).map((stage, index) => [
    `${STAGE_TITLES[index].replace(/^\d+\.\s*/, '')}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    ...extra[index],
  ].filter(Boolean).join(' · '))
}

// Статус (он же вкладка), по приоритету: ждут ответа, есть замечания, отклонённые строки или возвращён на доработку
// (ждёт действий владельца) → пройдены первые три этапа (маркировки получены; этапы 4–6 статус не меняют) → отправлено
// → в работе. Возвращённый не отправлен (sent = 0) — этапы 1–3 у него пройденными быть не могут, «Маркировки получены»
// он не перебивает; с отклонёнными строками заказ «Маркировки получены» не бывает.
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>): OrderStatus {
  if (orderReturned(item) || waitingRows(item) > 0 || item.remarks > 0 || item.rejected > 0) return 'action'
  if (currentStage(orderStages(item).slice(0, 3)) === 3) return 'done'
  return item.sent > 0 ? 'moderation' : 'work'
}

export const STATUSES: Record<OrderStatus, { tone: string; label: string }> = {
  action: { tone: 'warn', label: 'Нужно действие' },
  done: { tone: 'ok', label: 'Маркировки получены' },
  moderation: { tone: 'info', label: 'На модерации' },
  work: { tone: 'info', label: 'В работе' },
}

// Плашка статуса: у возвращённого на доработку — «Возвращён на доработку» вместо «Нужно действие» (тон тот же).
export function orderBadge(item: Order & Pick<MarkingFileSummary, 'remarks'>): { tone: string; label: string } {
  const status = orderStatus(item)
  return status === 'action' && orderReturned(item) ? { tone: 'warn', label: 'Возвращён на доработку' } : STATUSES[status]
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

// Поиск по клиенту (создавший заказ аккаунт) и имени файла без учёта регистра и ё/е; пустой запрос — все.
export function orderMatches(item: Pick<MarkingFileSummary, 'name' | 'createdByName'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')
  const needle = norm(query.trim())
  return !needle || norm(item.createdByName).includes(needle) || norm(item.name).includes(needle)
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
