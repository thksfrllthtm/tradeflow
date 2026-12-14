import { useSyncExternalStore } from 'react'
import { ShipmentInput, StockRow } from '../shipmentsApi'
import { StockFile, stockKey } from './stockModel'

// Выбор кодов для передачи — один на «Склад» и страницу файла: ключ строки заказа («fileId:sourceRow») →
// количество текстом, как в поле ввода. Нет ключа — строка не выбрана.
export type StockSelection = Record<string, string>

// Число из поля: целое без знаков; иначе (пусто, «2.5», «-1») — 0.
const codesOf = (text: string) => /^\d+$/.test(text.trim()) ? Number(text) : 0

// Отметить или снять файлы целиком: каждая строка с остатком — на весь остаток (частичный выбор заменяется).
export function pickFiles(selection: StockSelection, files: StockFile[], on: boolean): StockSelection {
  const next = { ...selection }
  for (const file of files) {
    for (const row of file.rows) {
      const key = stockKey(row)
      if (on && row.stock > 0) next[key] = String(row.stock)
      else if (!on) delete next[key]
    }
  }
  return next
}

// Набор позиций — вместо прежнего выбора («Отправить снова»).
export const selectionOf = (items: ShipmentInput[]): StockSelection => Object.fromEntries(items.map((item) => [stockKey(item), String(item.count)]))

// Сверка с остатками после загрузки: строки нет или на складе 0 — убрать, количество больше остатка — уменьшить
// до остатка. Ничего не изменилось — тот же объект (подписчики не перерисовываются).
export function reconcileSelection(selection: StockSelection, rows: StockRow[]): StockSelection {
  const keys = Object.keys(selection)
  if (keys.length === 0) return selection
  const stock = new Map(rows.map((row) => [stockKey(row), row.stock]))
  let next: StockSelection | null = null
  for (const key of keys) {
    const left = stock.get(key) ?? 0
    const value = selection[key]
    if (left > 0 && codesOf(value) <= left) continue
    next ??= { ...selection }
    if (left > 0) next[key] = String(left)
    else delete next[key]
  }
  return next ?? selection
}

// Состояние файла: не выбран, выбран целиком (каждая строка с остатком — на весь остаток) или частично;
// rows и codes — сколько его строк и кодов выбрано.
export type FilePick = { state: 'none' | 'whole' | 'partial'; rows: number; codes: number }

export function filePick(file: StockFile, selection: StockSelection): FilePick {
  let rows = 0, codes = 0, whole = true
  for (const row of file.rows) {
    const value = selection[stockKey(row)]
    if (value !== undefined) {
      rows++
      codes += codesOf(value)
    }
    if (row.stock > 0 && (value === undefined || codesOf(value) !== row.stock)) whole = false
  }
  return { state: rows === 0 ? 'none' : whole ? 'whole' : 'partial', rows, codes }
}

// Всего выбрано: файлов, строк и кодов.
export function selectionSummary(selection: StockSelection) {
  const files = new Set<string>()
  let rows = 0, codes = 0
  for (const [key, value] of Object.entries(selection)) {
    files.add(key.slice(0, key.indexOf(':')))
    rows++
    codes += codesOf(value)
  }
  return { files: files.size, rows, codes }
}

// Хранилище в памяти модуля: переживает переход между «Складом» и файлом, сбрасывается перезагрузкой вкладки.
let current: StockSelection = {}
const listeners = new Set<() => void>()

function commit(next: StockSelection) {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

export const stockSelection = {
  get: () => current,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  pickFiles: (files: StockFile[], on: boolean) => commit(pickFiles(current, files, on)),
  replace: (items: ShipmentInput[]) => commit(selectionOf(items)),
  reset: () => commit(Object.keys(current).length === 0 ? current : {}),
  reconcile: (rows: StockRow[]) => commit(reconcileSelection(current, rows)),
}

export const useStockSelection = () => useSyncExternalStore(stockSelection.subscribe, stockSelection.get)
