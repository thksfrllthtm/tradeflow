import { MarkingFileSummary } from './markingApi'

// Список заказов маркировок: пять этапов, статус и вкладка, внимание, поиск и сводные цифры — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'waiting' | 'checkedRows' | 'sent' | 'processing' | 'received' | 'returnedAt'>

// Подписи этапов в шапке столбца «Ход работы».
export const STAGE_TITLES = ['1. Заполнено', '2. Проверено программой', '3. Отправлено на модерацию', '4. На обработке системой', '5. Маркировки получены']

export type OrderStage = { done: number; total: number }
export type OrderStatus = 'action' | 'done' | 'moderation' | 'work'

export const stageDone = (stage: OrderStage) => stage.total > 0 && stage.done >= stage.total

// Пять этапов «сделано/всего строк»; сделанное ограничено сверху числом строк (рассинхрон не переполняет полоску).
export function orderStages(item: Order): OrderStage[] {
  return [item.ready, item.checkedRows, item.sent, item.processing, item.received]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Текущий этап — первый незавершённый (индекс 0–4); все пройдены — 5.
export function currentStage(stages: OrderStage[]): number {
  const index = stages.findIndex((stage) => !stageDone(stage))
  return index === -1 ? stages.length : index
}

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Что в этапе ждёт действия человека — этап жёлтый с этой подписью ('' — ничего): строки с вопросами, неразобранные
// замечания проверки, возврат с модерации. У отправленного заказа вопросы и замечания ждут импортера — этап 4, одной
// строкой через « · »; у неотправленного вопросы — этап 1, замечания — этап 2, возврат — этап 3. У этапа 5 случаев нет.
export function stageAlerts(item: Order & Pick<MarkingFileSummary, 'remarks'>): string[] {
  const waiting = waitingRows(item)
  const questions = waiting > 0 ? `ждут ответа: ${waiting}` : ''
  const remarks = item.remarks > 0 ? `замечаний: ${item.remarks}` : ''
  if (item.sent > 0) return ['', '', '', [questions, remarks].filter(Boolean).join(' · '), '']
  return [questions, remarks, orderReturned(item) ? 'возвращён' : '', '', '']
}

// Статус (он же вкладка), по приоритету: ждут ответа, есть замечания или возвращён на доработку (ждёт действий
// владельца) → все этапы пройдены → отправлено → в работе. Возвращённый не отправлен (sent = 0) — все этапы у него
// пройденными быть не могут, «Маркировки получены» он не перебивает.
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>): OrderStatus {
  if (orderReturned(item) || waitingRows(item) > 0 || item.remarks > 0) return 'action'
  if (currentStage(orderStages(item)) === 5) return 'done'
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
export function orderAttention(item: Pick<MarkingFileSummary, 'waiting' | 'ask' | 'remarks' | 'aiSkipped'>): { label: string; tip?: string }[] {
  const result: { label: string; tip?: string }[] = []
  const waiting = waitingRows(item)
  if (waiting > 0) result.push({ label: `Ждут ответа: ${waiting}`, tip: `Ячеек без ответа: ${item.ask}` })
  if (item.remarks > 0) result.push({ label: `Замечаний: ${item.remarks}` })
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
