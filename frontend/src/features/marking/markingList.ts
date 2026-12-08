import { MarkingFileSummary } from './markingApi'

// Список заказов маркировок: пять этапов, статус и вкладка, внимание, поиск и сводные цифры — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'checkedRows' | 'sent' | 'processing' | 'received'>

// Подписи этапов в шапке столбца «Ход работы» и что делается на этапе — для строки под статусом.
export const STAGE_TITLES = ['1. Заполнено', '2. Проверено программой', '3. Отправлено на модерацию', '4. На обработке системой', '5. Маркировки получены']
const STAGE_WORK = ['заполнение', 'проверка программой', 'отправка на модерацию', 'обработка системой', 'получение маркировок']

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
export const waitingRows = (item: Pick<MarkingFileSummary, 'rows' | 'ready'>) => Math.max(0, item.rows - item.ready)

// Статус (он же вкладка), по приоритету: ждут ответа или есть замечания → все этапы пройдены → отправлено → в работе.
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>): OrderStatus {
  if (waitingRows(item) > 0 || item.remarks > 0) return 'action'
  if (currentStage(orderStages(item)) === 5) return 'done'
  return item.sent > 0 ? 'moderation' : 'work'
}

export const STATUSES: Record<OrderStatus, { tone: string; label: string }> = {
  action: { tone: 'warn', label: 'Нужно действие' },
  done: { tone: 'ok', label: 'Маркировки получены' },
  moderation: { tone: 'info', label: 'На модерации' },
  work: { tone: 'info', label: 'В работе' },
}

// Строка под статусом: «Этап 2 из 5: проверка программой» или «Все 5 этапов пройдены».
export function stageText(item: Order): string {
  const current = currentStage(orderStages(item))
  return current === 5 ? 'Все 5 этапов пройдены' : `Этап ${current + 1} из 5: ${STAGE_WORK[current]}`
}

// Плашки «Внимание» (tip — подсказка при наведении); пустой список — всё в порядке.
export function orderAttention(item: Pick<MarkingFileSummary, 'rows' | 'ready' | 'ask' | 'remarks'>): { label: string; tip?: string }[] {
  const result: { label: string; tip?: string }[] = []
  const waiting = waitingRows(item)
  if (waiting > 0) result.push({ label: `Ждут ответа: ${waiting}`, tip: `Ячеек без ответа: ${item.ask}` })
  if (item.remarks > 0) result.push({ label: `Замечаний: ${item.remarks}` })
  return result
}

// Поиск по клиенту и имени файла без учёта регистра и ё/е; пустой запрос — все.
export function orderMatches(item: Pick<MarkingFileSummary, 'name' | 'client'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')
  const needle = norm(query.trim())
  return !needle || norm(item.client).includes(needle) || norm(item.name).includes(needle)
}

// Сводные цифры по всем заказам: число заказов по статусам и сколько строк всего ждут ответа.
export function orderCounts(items: (Order & Pick<MarkingFileSummary, 'remarks'>)[]) {
  const counts: Record<OrderStatus | 'all' | 'waiting', number> = { all: items.length, action: 0, done: 0, moderation: 0, work: 0, waiting: 0 }
  for (const item of items) {
    counts[orderStatus(item)]++
    counts.waiting += waitingRows(item)
  }
  return counts
}
