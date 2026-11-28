import { request } from '@/shared/api/client'
import { saveResponse } from '@/shared/api/download'

// Ячейка результата: source — что было в файле; status: ok — подошло как есть, fixed — исправил словарь,
// прошлое решение человека или пересчёт, ai — решил ИИ (by — модели), ask — нужен человек (options — варианты,
// сначала вероятные; note — в чём вопрос).
export type MarkingStatus = 'ok' | 'fixed' | 'ai' | 'ask'
export type MarkingCell = { source: string; value: string; status: MarkingStatus; by?: string; options?: string[]; note?: string }
export type MarkingRow = { sourceRow: number; cells: Record<string, MarkingCell> }
// options — только у полей-списков (значения выпадающего списка m-ark.asia).
export type MarkingField = { key: string; title: string; options?: string[] }
export type MarkingAI = { used: string[]; error: string }
export type MarkingResult = { fileName: string; sheets: string[]; sheet: string; fields: MarkingField[]; rows: MarkingRow[]; ai: MarkingAI }
// Замечание проверки: rows — номера строк файла (sourceRow), field — ключ поля, suggestion — значение из списка сайта
// (если ИИ уверен), byPhoto — предложено по фото. checked — сколько разных сочетаний проверено.
export type MarkingRemark = { rows: number[]; field: string; text: string; suggestion?: string; byPhoto?: boolean }
export type MarkingCheck = { remarks: MarkingRemark[]; checked: number; ai: MarkingAI }
// Переключатели моделей ИИ маркировок; available: false — у сервера нет ключа. models — из чего можно выбрать
// модель слота (старый сервер не присылает — выбора нет).
export type MarkingModel = { name: string; enabled: boolean; available: boolean; models?: string[] }
export type MarkingAISettings = { first: MarkingModel; second: MarkingModel }

// Маркировки (только администратор): Excel поставщика → строки в порядке столбцов m-ark.asia.
export const markingApi = {
  parse: async (file: File, sheet?: string): Promise<MarkingResult> => {
    const form = new FormData()
    form.append('file', file)
    if (sheet) form.append('sheet', sheet)
    const response = await fetch('/api/marking/parse', { method: 'POST', credentials: 'include', body: form })
    const body = await response.json().catch(() => ({})) as MarkingResult & { error?: { message?: string } }
    if (!response.ok) throw new Error(body.error?.message ?? 'Не удалось разобрать файл')
    return body
  },
  // ИИ проверяет готовую таблицу (ничего не меняет — только замечания). Файл и лист — для фото, только .xlsx
  // (из .xls сервер фото не читает — файл не нужен).
  check: async (rows: MarkingRow[], file?: File, sheet?: string): Promise<MarkingCheck> => {
    const form = new FormData()
    form.append('rows', JSON.stringify(rows.map((row) => ({ sourceRow: row.sourceRow,
      cells: Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [key, { source: cell.source, value: cell.value, status: cell.status }])) }))))
    if (file && /\.xlsx$/i.test(file.name)) {
      form.append('file', file)
      if (sheet) form.append('sheet', sheet)
    }
    const response = await fetch('/api/marking/check', { method: 'POST', credentials: 'include', body: form })
    const body = await response.json().catch(() => ({})) as MarkingCheck & { error?: { message?: string } }
    if (!response.ok) throw new Error(body.error?.message ?? 'Не удалось проверить таблицу')
    return body
  },
  // Запомнить решение человека: этот текст из файла в этом поле больше не спрашивается.
  saveDecision: (field: string, source: string, value: string) =>
    request<void>('/api/marking/decisions', { method: 'POST', body: JSON.stringify({ field, source, value }) }),
  // Скачать таблицу Excel текущего состояния (с ответами на вопросы).
  exportXlsx: async (fileName: string, rows: MarkingRow[]) => {
    const body = { fileName, rows: rows.map((row) => ({ cells: Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [key, { value: cell.value, status: cell.status }])) })) }
    const response = await fetch('/api/marking/export', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { error?: { message?: string } }
      throw new Error(error.error?.message ?? 'Не удалось скачать Excel')
    }
    await saveResponse(response, `${fileName.replace(/\.[^.]+$/, '')}-маркировка.xlsx`)
  },
  aiSettings: () => request<MarkingAISettings>('/api/marking/ai'),
  // models — выбор модели слота; не заданная модель не меняется.
  changeAiSettings: (firstEnabled: boolean, secondEnabled: boolean, models?: { firstModel?: string; secondModel?: string }) =>
    request<MarkingAISettings>('/api/marking/ai', { method: 'PUT', body: JSON.stringify({ firstEnabled, secondEnabled, ...models }) }),
}
