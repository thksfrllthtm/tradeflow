import { MarkingCell, MarkingResult } from './markingApi'

// Текст из файла без учёта регистра, ё и лишних пробелов — так же, как сервер сравнивает запомненные решения (marking.NormKey).
const sourceKey = (source: string) => source.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Кто решил ячейку: сервер так помечает ответы человека (в этом файле и запомненные из прошлых).
export const BY_HUMAN = 'человек'

// Та же ошибка: в файле тот же текст (по sourceKey) и сейчас то же значение. Статус не важен.
const sameAs = (cell: MarkingCell | undefined, key: string, from: string): cell is MarkingCell =>
  cell !== undefined && sourceKey(cell.source) === key && cell.value === from

// Сколько ячеек поля получат ответ: текст из файла — source, текущее значение — from.
export function sameCells(result: MarkingResult, field: string, source: string, from: string): number {
  const key = sourceKey(source)
  return result.rows.filter((row) => sameAs(row.cells[field], key, from)).length
}

// Сколько ячеек поля с этим текстом из файла (любое значение) — так сервер группирует запомненные ответы.
export function sourceCells(result: MarkingResult, field: string, source: string): number {
  const key = sourceKey(source)
  return result.rows.filter((row) => { const cell = row.cells[field]; return cell !== undefined && sourceKey(cell.source) === key }).length
}

// Новый результат: ответ человека во все ячейки поля с той же ошибкой (тот же текст из файла и то же значение from).
// Варианты и пояснение остаются — понадобятся, если человек передумает.
export function applyDecision(result: MarkingResult, field: string, source: string, from: string, value: string): MarkingResult {
  const key = sourceKey(source)
  return {
    ...result,
    rows: result.rows.map((row) => {
      const cell = row.cells[field]
      if (!sameAs(cell, key, from)) return row
      return { ...row, cells: { ...row.cells, [field]: { ...cell, value, status: 'fixed', by: BY_HUMAN } } }
    }),
  }
}

// Сколько ячеек исправлено, решено ИИ и ждёт ответа.
export function countStatuses(result: MarkingResult) {
  const counts = { fixed: 0, ai: 0, ask: 0 }
  for (const row of result.rows) {
    for (const cell of Object.values(row.cells)) if (cell.status !== 'ok') counts[cell.status]++
  }
  return counts
}

// Варианты выпадающего списка: сначала предложенные, потом остальные из списка сайта, без повторов.
export const selectOptions = (suggested: string[] = [], all: string[] = []) => [...new Set([...suggested, ...all])]
