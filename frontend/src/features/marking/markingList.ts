import { plural } from '@/shared/lib/plural'
import { MarkingFileSummary } from './markingApi'

// Список заказов маркировок: девять этапов, статус и вкладка, внимание, поиск и сводные цифры — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'waiting' | 'sent' | 'processing' | 'received' | 'rejected' | 'returnedAt' | 'shipped' | 'importer' | 'circulated' | 'handed'>

// Названия этапов — заголовки колонок и начало подсказок.
export const STAGE_TITLES = ['Создано заявок', 'Модерировано', 'Коды создаются', 'Коды получены', 'Коды нанесены', 'Коды высланы', 'У импортёра', 'Введены в оборот', 'У клиента']

export type OrderStage = { done: number; total: number }
export type OrderStatus = 'action' | 'done' | 'moderation' | 'work'

export const stageDone = (stage: OrderStage) => stage.total > 0 && stage.done >= stage.total

// Девять этапов «сделано/всего строк»; сделанное ограничено числом строк (рассинхрон не переполняет полоску).
// «Модерировано» — строки на обработке, с кодами и отклонённые (отклонённая модерацию прошла, с отказом);
// «Коды создаются» — только те, что на обработке сейчас (не накопительно); «Коды нанесены» — шага нанесения ещё нет,
// всегда 0. Этапы 6–9 — строки, все коды которых в передачах карго, приняты импортёром, введены в оборот, переданы клиенту.
export function orderStages(item: Order): OrderStage[] {
  return [item.ready, item.processing + item.received + item.rejected, item.processing, item.received, 0, item.shipped, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Подсказка каждого этапа: «Название: сделано из всего строк» и через « · » ненулевые подробности — возврат
// на доработку у «Модерировано», отклонённые у «Коды получены», частично дошедшие у этапов 6–9. Вопросы и замечания
// здесь не пишутся — они в колонке «Внимание».
export function stageDetails(item: Order & Pick<MarkingFileSummary, 'shippedPart' | 'importerPart' | 'circulatedPart' | 'handedPart'>): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = ['', orderReturned(item) ? 'возвращён на доработку' : '', '', item.rejected > 0 ? `отклонено: ${item.rejected}` : '', '',
    part(item.shippedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return orderStages(item).map((stage, index) => [
    `${STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Статус (он же вкладка), по приоритету: ждут ответа, есть замечания, отклонённые строки или возвращён на доработку
// (ждёт действий владельца) → все строки созданы, модерированы и получили коды (маркировки получены; «Коды создаются»
// и этапы 5–9 статус не меняют) → отправлено → в работе. Возвращённый не отправлен (sent = 0) — коды у него получены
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
