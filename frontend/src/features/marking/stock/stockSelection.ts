import { useSyncExternalStore } from 'react'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { ShipmentInput, StockRow } from '../shipmentsApi'
import { StockFile, stockKey } from './stockModel'

// Выбор кодов для передачи — один на «Склад» и страницу файла: ключ строки заказа («fileId:sourceRow») →
// количество текстом, как в поле ввода. Нет ключа — строка не выбрана.
export type StockSelection = Record<string, string>

// Количество из поля — один разбор для подсчёта и проверки: пробельные символы убираются везде («1 2» — 12);
// остались не только цифры (пусто, «2.5», «-1») — null.
function parseCount(text: string) {
  const clean = text.replace(/\s/g, '')
  return /^\d+$/.test(clean) ? Number(clean) : null
}

// Число кодов из поля; неверное количество — 0.
const codesOf = (text: string) => parseCount(text) ?? 0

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

// Отметить или снять строки (одну или показанные поиском): отмеченная получает весь остаток, уже выбранная сохраняет
// введённое количество; строку без остатка не отметить. Снять — убрать из выбора.
export function pickRows(selection: StockSelection, rows: StockRow[], on: boolean): StockSelection {
  let next: StockSelection | null = null
  for (const row of rows) {
    const key = stockKey(row)
    if (on ? row.stock <= 0 || key in selection : !(key in selection)) continue
    next ??= { ...selection }
    if (on) next[key] = String(row.stock)
    else delete next[key]
  }
  return next ?? selection
}

// Самое длинное количество в поле, знаков без пробелов.
export const COUNT_LENGTH = 6

// Ввод в поле количества (и вставка): пробелы убираются («1 000» — «1000»), остальное остаётся как ввёл клиент
// («32.5», «-3», «20шт») — ошибку покажет countError, молча выкинутая точка сделала бы из «32.5» 325.
// Длиннее COUNT_LENGTH — правка не принимается, в поле прежнее значение.
export function acceptCount(text: string, previous: string) {
  const clean = text.replace(/\s/g, '')
  return clean.length <= COUNT_LENGTH ? clean : previous
}

// Ошибка количества строки, '' — годится. Количество — целое от 1 до остатка; ведущие нули не мешают («007» — 7).
// Её же проверяет отправка.
export function countError(text: string, stock: number) {
  const count = parseCount(text)
  if (count === null) return /\S/.test(text) ? 'Только целое число' : 'Укажите количество'
  if (count < 1) return 'Минимум 1'
  if (count > stock) return `На складе только ${formatRuNumber(stock)}`
  return ''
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
  pickRows: (rows: StockRow[], on: boolean) => commit(pickRows(current, rows, on)),
  // Количество выбранной строки текстом, как в поле; невыбранную не трогает.
  setCount: (key: string, text: string) => {
    if (key in current && current[key] !== text) commit({ ...current, [key]: text })
  },
  replace: (items: ShipmentInput[]) => commit(selectionOf(items)),
  reset: () => commit(Object.keys(current).length === 0 ? current : {}),
  reconcile: (rows: StockRow[]) => commit(reconcileSelection(current, rows)),
}

export const useStockSelection = () => useSyncExternalStore(stockSelection.subscribe, stockSelection.get)
