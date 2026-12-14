import { ShipmentInput, StockRow } from './shipmentsApi'

// Выбор на складе: ключ строки заказа → введённое количество (текстом, как в поле). Нет ключа — галочка снята.
export type StockSelection = Record<string, string>

export const stockKey = (row: Pick<StockRow, 'fileId' | 'sourceRow'>) => `${row.fileId}:${row.sourceRow}`

// Галочка: снять или поставить; поставленная — сразу весь остаток строки. Пустую строку (stock = 0) выбрать нельзя.
export function toggleStock(selection: StockSelection, row: StockRow): StockSelection {
  const key = stockKey(row)
  if (key in selection) {
    const rest = { ...selection }
    delete rest[key]
    return rest
  }
  return row.stock > 0 ? { ...selection, [key]: String(row.stock) } : selection
}

// Количество строки годится: целое от 1 до остатка на складе.
export const validCount = (text: string, stock: number) => /^\d+$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= stock

// Что отправить по выбору: позиции и сумма кодов; ok — у всех выбранных количество годится и выбрано хоть что-то.
export function selectedShipment(rows: StockRow[], selection: StockSelection) {
  const picked = rows.filter((row) => stockKey(row) in selection)
  const items: ShipmentInput[] = picked.map((row) => ({ fileId: row.fileId, sourceRow: row.sourceRow, count: Number(selection[stockKey(row)]) }))
  const ok = picked.length > 0 && picked.every((row) => validCount(selection[stockKey(row)], row.stock))
  return { items, total: ok ? items.reduce((sum, item) => sum + item.count, 0) : 0, ok }
}

// «Выбрать все показанные»: on — галочки всем непустым строкам (уже выбранные сохраняют введённое количество), иначе снять.
export function pickAllStock(selection: StockSelection, rows: StockRow[], on: boolean): StockSelection {
  const next = { ...selection }
  for (const row of rows) {
    const key = stockKey(row)
    if (!on) delete next[key]
    else if (row.stock > 0 && !(key in next)) next[key] = String(row.stock)
  }
  return next
}

// Отправка целыми файлами: каждая непустая строка целиком.
export function wholeStock(rows: StockRow[]) {
  const items: ShipmentInput[] = rows.filter((row) => row.stock > 0).map((row) => ({ fileId: row.fileId, sourceRow: row.sourceRow, count: row.stock }))
  return { items, total: items.reduce((sum, item) => sum + item.count, 0) }
}

// Поиск по наименованию и артикулу без учёта регистра.
export function stockMatches(row: StockRow, query: string) {
  const needle = query.trim().toLowerCase()
  return needle === '' || row.name.toLowerCase().includes(needle) || row.article.toLowerCase().includes(needle)
}

// Файл склада (заказ): его строки и суммы кодов по ним.
export type StockFile = { fileId: number; fileName: string; fileCreatedAt: string; rows: StockRow[]; stock: number; sent: number; accepted: number }

// Склад по файлам; порядок — как пришли строки (сервер ставит новые файлы сверху).
export function stockFiles(rows: StockRow[]): StockFile[] {
  const files = new Map<number, StockFile>()
  for (const row of rows) {
    const file = files.get(row.fileId) ?? { fileId: row.fileId, fileName: row.fileName, fileCreatedAt: row.fileCreatedAt, rows: [], stock: 0, sent: 0, accepted: 0 }
    files.set(row.fileId, file)
    file.rows.push(row)
    file.stock += row.stock
    file.sent += row.sent
    file.accepted += row.accepted
  }
  return [...files.values()]
}
