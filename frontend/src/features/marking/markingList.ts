import { MarkingFileSummary } from './markingApi'

// Список файлов маркировок: ход работы, внимание, статус, вкладка и поиск — без React.

export type MarkingTab = 'action' | 'ready' | 'exported'
export type MarkingStage = { label: string; value: number; max: number; tone?: 'warn' }

// Три полоски хода работы: заполнено (строки без вопросов из всех) → проверка → выгрузка.
export function fileProgress(item: Pick<MarkingFileSummary, 'rows' | 'ready' | 'checked' | 'remarks' | 'exportedAt'>): MarkingStage[] {
  // Подписи короткие: длинные в узком столбце обрезаются многоточием.
  const check: MarkingStage = !item.checked ? { label: 'Не проверено', value: 0, max: 1 }
    : item.remarks > 0 ? { label: `Замечаний: ${item.remarks}`, value: 1, max: 1, tone: 'warn' }
    : { label: 'Проверено', value: 1, max: 1 }
  return [
    { label: `Заполнено ${item.ready}/${item.rows}`, value: Math.min(item.ready, item.rows), max: item.rows },
    check,
    item.exportedAt ? { label: 'Выгружено', value: 1, max: 1 } : { label: 'Не выгружено', value: 0, max: 1 },
  ]
}

// Вкладка и статус (взаимоисключающие): есть вопросы или замечания → выгружено → готово к вставке.
export function fileTab(item: Pick<MarkingFileSummary, 'ask' | 'remarks' | 'exportedAt'>): MarkingTab {
  if (item.ask > 0 || item.remarks > 0) return 'action'
  return item.exportedAt ? 'exported' : 'ready'
}

const states: Record<MarkingTab, { tone: string; label: string }> = {
  action: { tone: 'warn', label: 'Нужно действие' },
  ready: { tone: 'info', label: 'Готово к вставке' },
  exported: { tone: 'ok', label: 'Выгружено' },
}

export const fileState = (item: Pick<MarkingFileSummary, 'ask' | 'remarks' | 'exportedAt'>) => states[fileTab(item)]

// Чипы «Внимание»; пустой список — всё в порядке.
export function fileAttention(item: Pick<MarkingFileSummary, 'ask' | 'remarks'>): { tone: 'warn'; label: string }[] {
  const result: { tone: 'warn'; label: string }[] = []
  if (item.ask > 0) result.push({ tone: 'warn', label: `Ждут ответа: ${item.ask}` })
  if (item.remarks > 0) result.push({ tone: 'warn', label: `Замечаний: ${item.remarks}` })
  return result
}

// Поиск по имени файла без учёта регистра и ё/е; пустой запрос — все.
export function fileMatches(item: Pick<MarkingFileSummary, 'name'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')
  const needle = norm(query.trim())
  return !needle || norm(item.name).includes(needle)
}
