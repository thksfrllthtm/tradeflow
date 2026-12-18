import { useSyncExternalStore } from 'react'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Cargo, ShipmentInput, StockRow, StockShort } from '../shipmentsApi'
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
export const codesOf = (text: string) => parseCount(text) ?? 0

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
// Её же проверяет отправка. only — подпись «больше остатка» стороны склада (side.act.only), без неё — клиента и карго.
export const ON_STOCK_ONLY = (left: string) => `На складе только ${left}`
export function countError(text: string, stock: number, only = ON_STOCK_ONLY) {
  const count = parseCount(text)
  if (count === null) return /\S/.test(text) ? 'Только целое число' : 'Укажите количество'
  if (count < 1) return 'Минимум 1'
  if (count > stock) return only(formatRuNumber(stock))
  return ''
}

// «Отправить снова»: строки передачи добавляются к выбору. Уже выбранная строка получает большее из выбранного и
// количества передачи (не сумму — повторное нажатие не удваивает); пустое или неверное выбранное — количество передачи.
// Остальные строки как были; ничего не изменилось — тот же объект.
export function addItems(selection: StockSelection, items: ShipmentInput[]): StockSelection {
  let next: StockSelection | null = null
  for (const item of items) {
    const key = stockKey(item)
    const chosen = key in selection ? parseCount(selection[key]) : null
    if (chosen !== null && chosen >= item.count) continue
    next ??= { ...selection }
    next[key] = String(item.count)
  }
  return next ?? selection
}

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

// Выбранные строки склада, у которых количество неверно, — в порядке строк склада (как их отдал сервер).
export const selectionErrors = (selection: StockSelection, rows: StockRow[]) =>
  rows.filter((row) => { const value = selection[stockKey(row)]; return value !== undefined && countError(value, row.stock) !== '' })

// Позиции передачи — выбранные строки с верным количеством, в порядке строк склада.
export const sendItems = (selection: StockSelection, rows: StockRow[]): ShipmentInput[] => rows.flatMap((row) => {
  const value = selection[stockKey(row)]
  return value !== undefined && countError(value, row.stock) === '' ? [{ fileId: row.fileId, sourceRow: row.sourceRow, count: codesOf(value) }] : []
})

// Подпись запроса передачи: карго и позиции без учёта порядка. Та же подпись — тот же ключ запроса (повтор).
export const requestSign = (cargoId: number, items: ShipmentInput[]) =>
  `${cargoId}|${items.map((item) => `${stockKey(item)}:${item.count}`).sort().join(',')}`

// Что изменилось в выборе: было выбрано chosen, на складе stock (0 — строка убрана из выбора).
export type ShortChange = { key: string; chosen: number; stock: number }

// Нехватка применяется к выбору: количество уменьшается до остатка, строка без остатка убирается. В изменениях —
// только выбранные строки, где на складе меньше выбранного; пусто — нехватка не про этот выбор, выбор как был.
export function applyShort(selection: StockSelection, short: StockShort[]) {
  const next = { ...selection }
  const changes: ShortChange[] = []
  for (const item of short) {
    const key = stockKey(item)
    if (!(key in selection)) continue
    const chosen = codesOf(selection[key])
    const stock = Math.max(0, item.stock)
    if (stock >= chosen) continue
    if (stock > 0) next[key] = String(stock)
    else delete next[key]
    changes.push({ key, chosen, stock })
  }
  return { selection: changes.length > 0 ? next : selection, changes }
}

// Новый ключ запроса. randomUUID есть только на https и localhost — иначе те же 128 бит из getRandomValues.
export const newKey = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')

// Хранилище в памяти модуля: переживает переход между «Складом» и файлом, сбрасывается перезагрузкой вкладки.
// Кроме выбора строк — у открытой стороны склада (use): выбранный карго (общий для обеих страниц), ключ запроса
// передачи с его подписью (живёт, пока не пришёл успех и не изменились карго, состав или количество) и строка, которую
// надо показать («Показать ошибку»).
// unconfirmed — ответ на отправку с этим ключом потерялся (сбой сети): создана ли передача, неизвестно — до новой
// отправки это надо узнать у сервера (shipmentsApi.byKey).
let current: StockSelection = {}
let cargo: Cargo | null = null
type Pending = { sign: string; key: string; unconfirmed: boolean }
let pending: Pending | null = null
let reveal: string | null = null
// Сторона склада, чей выбор сейчас в хранилище, и отложенные выборы других сторон: у импортёра их две, и выбор или
// ключ запроса одной страницы не должен попасть на другую. '' — сторона ещё не открыта: выбор («Отправить снова» из
// «Передач») достаётся первой открытой.
let side = ''
type Slot = { current: StockSelection; cargo: Cargo | null; pending: Pending | null; reveal: string | null }
const saved = new Map<string, Slot>()
const listeners = new Set<() => void>()

const notify = () => { for (const listener of listeners) listener() }

// Запись отложенной стороны section — ответ на её запрос пришёл, когда открыта уже другая страница; null — сторона
// открыта (её поля — в хранилище; ни одна сторона ещё не открыта — тоже). Записи нет (сторону не открывали) — пустая,
// ни к чему не привязанная: менять нечего.
const away = (section: string): Slot | null => !side || section === side ? null
  : saved.get(section) ?? { current: {}, cargo: null, pending: null, reveal: null }

// Выбор, карго, ключ запроса и строка для показа у открытой стороны — пустые.
function clearOpen() {
  if (Object.keys(current).length === 0 && !cargo && !pending && !reveal) return
  current = {}
  cargo = null
  pending = null
  reveal = null
  notify()
}

function commit(next: StockSelection) {
  if (next === current) return
  current = next
  notify()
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
  add: (items: ShipmentInput[]) => commit(addItems(current, items)),
  // Снять все строки («Сбросить» в полосе отправки); карго остаётся.
  clear: () => commit(Object.keys(current).length === 0 ? current : {}),
  // Открыта страница стороны: выбор прежней стороны откладывается, этой — возвращается (не было — пустой).
  use: (next: string) => {
    if (next === side) return
    const before = side
    side = next
    if (!before) return
    saved.set(before, { current, cargo, pending, reveal })
    ;({ current, cargo, pending, reveal } = saved.get(next) ?? { current: {}, cargo: null, pending: null, reveal: null })
    saved.delete(next)
    notify()
  },
  // Всё сразу у всех сторон — выбор, карго, ключ запроса: выход и конец сессии.
  reset: () => {
    side = ''
    saved.clear()
    clearOpen()
  },
  // Отправка стороны section прошла: всё сразу — у неё. Ответы на отправку (sent, applyShort, lose, requestKey, confirm)
  // адресуются стороне, с которой ушёл запрос: её страницу могли сменить другой, не дождавшись ответа, — тогда меняется
  // её отложенная запись, а выбор открытой страницы не тронут. Без section — открытая сторона.
  sent: (section = side) => {
    if (away(section)) saved.delete(section)
    else clearOpen()
  },
  reconcile: (rows: StockRow[]) => commit(reconcileSelection(current, rows)),
  // Остатков не хватило (409): выбор уменьшен; возвращает, что изменилось.
  applyShort: (short: StockShort[], section = side) => {
    const slot = away(section)
    const { selection, changes } = applyShort(slot ? slot.current : current, short)
    if (slot) slot.current = selection
    else commit(selection)
    return changes
  },
  cargo: () => cargo,
  setCargo: (next: Cargo | null) => {
    if (next?.id === cargo?.id && next?.name === cargo?.name) return
    cargo = next
    notify()
  },
  // Ключ запроса для этой подписи: та же подпись — прежний ключ (повтор после сбоя сети), другая — новый.
  requestKey: (sign: string, section = side) => {
    const slot = away(section)
    const was = slot ? slot.pending : pending
    if (was?.sign === sign) return was.key
    const next = { sign, key: newKey(), unconfirmed: false }
    if (slot) slot.pending = next
    else pending = next
    return next.key
  },
  // Ответ на отправку с текущим ключом не получен (сбой сети).
  lose: (section = side) => {
    const slot = away(section)
    const was = slot ? slot.pending : pending
    if (was) was.unconfirmed = true
  },
  // Ключ, ответ на который потерян; null — такого нет.
  unconfirmedKey: () => pending?.unconfirmed ? pending.key : null,
  // Сервер ответил, что передачи с этим ключом нет.
  confirm: (key: string, section = side) => {
    const slot = away(section)
    const was = slot ? slot.pending : pending
    if (was?.key === key) was.unconfirmed = false
  },
  revealed: () => reveal,
  // Строка, к которой привести клиента; null — уже показана.
  reveal: (key: string | null) => {
    if (key === reveal) return
    reveal = key
    notify()
  },
}

export const useStockSelection = () => useSyncExternalStore(stockSelection.subscribe, stockSelection.get)
export const useStockCargo = () => useSyncExternalStore(stockSelection.subscribe, stockSelection.cargo)
export const useStockReveal = () => useSyncExternalStore(stockSelection.subscribe, stockSelection.revealed)
