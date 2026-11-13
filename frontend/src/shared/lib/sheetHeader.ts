import { GoodsParseResult, GoodsParseRow } from '@/shared/types/goods'

// Лист читается как в Excel (headerRow 0): колонки A, B, …, строки с первой. Чтобы колонки находились
// по названиям, берём названия из найденной строки заголовков: names[i] — название колонки headers[i].
// rows — строки ниже заголовков с ключами-названиями (для угадывания по содержимому).
export function namedColumns(parsed: GoodsParseResult, headerRow: number): { names: string[]; rows: GoodsParseRow[] } {
  const header = parsed.rows.find((row) => row.sourceRow === headerRow)
  const seen = new Map<string, number>()
  const names = parsed.headers.map((letter) => {
    const base = (header?.values[letter] ?? '').trim() || letter
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return count > 1 ? `${base} (${count})` : base
  })
  const rows = parsed.rows.filter((row) => row.sourceRow > headerRow).map((row) => ({
    ...row, values: Object.fromEntries(parsed.headers.map((letter, index) => [names[index], row.values[letter] ?? ''])),
  }))
  return { names, rows }
}

// Строка заголовков и всё над ней (шапка инвойса) — не товары: флажки снимаются.
export function excludeThrough(parsed: GoodsParseResult, headerRow: number): GoodsParseResult {
  return { ...parsed, rows: parsed.rows.map((row) => row.sourceRow <= headerRow ? { ...row, included: false } : row) }
}
