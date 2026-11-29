import { plural } from '@/shared/lib/plural'
import { MarkingCell, MarkingResult, MarkingRow } from './markingApi'

// Текст из файла без учёта регистра, ё и лишних пробелов — так же, как сервер сравнивает запомненные решения (marking.NormKey).
const sourceKey = (source: string) => source.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Кто решил ячейку: сервер так помечает ответы человека (в этом файле и запомненные из прошлых).
export const BY_HUMAN = 'человек'
// Значение посчитано из соседних количеств после правки человека.
export const BY_CALC = 'расчёт'

// Число из ячейки количества — как parseCount на сервере: только цифры (пробелы внутри убираются), не больше миллиона;
// пустое или не число — 0 (все проверки ниже требуют > 0).
function count(cell: MarkingCell | undefined): number {
  const text = (cell?.value ?? '').trim().replace(/ /g, '')
  const n = /^\d+$/.test(text) ? Number(text) : 0
  return n <= 1_000_000 ? n : 0
}

// Посчитанное значение в ячейку; уже такое же — строку не трогаем (не перекрашиваем «ok» зря), кроме вопроса:
// совпадение снимает расхождение, из-за которого он стоял.
function putCount(row: MarkingRow, key: string, cell: MarkingCell, n: number, note: string): MarkingRow {
  const value = String(n)
  return value === cell.value && cell.status !== 'ask' ? row : { ...row, cells: { ...row.cells, [key]: { ...cell, value, status: 'fixed', by: BY_CALC, note } } }
}

// Пустая ячейка без отметок «кто решил» и пояснения; источник и варианты остаются. Ячейки нет — та же строка.
function clearCell(row: MarkingRow, key: string): MarkingRow {
  const cell = row.cells[key]
  if (!cell) return row
  const { by: _by, note: _note, ...rest } = cell
  return { ...row, cells: { ...row.cells, [key]: { ...rest, value: '', status: 'ok' } } }
}

// Пересчёт количеств после правки поля edited (по мотивам countCells на сервере):
// 0) коробки очищены (или не число) — посчитанные из них пары в коробке и итого очищаются (они уже неверны);
// 1) коробки или пары в коробке → итого = коробок × пар; одно из них пусто — посчитанное раньше итого очищается,
//    итого человека не трогаем; пары в коробке были посчитаны из итого человека — смена коробок пересчитывает пары
//    (правило 2), а не затирает итого;
// 2) итого (или коробки при пустых парах в коробке) → пар в коробке = итого ÷ коробок; не делится — вопрос на итого,
//    как сервер (parse.go), пары в коробке не трогаем; вопрос на итого снимается, когда пары в коробке посчитаны
//    из итого без остатка.
// В отличие от сервера, вопрос (ask) в посчитанной ячейке перезаписывается: правка человека разрешает расхождение.
// Нечего считать — та же строка.
export function recountRow(row: MarkingRow, edited: string): MarkingRow {
  const { boxes, pairsPerBox, totalPairs } = row.cells
  const B = count(boxes), P = count(pairsPerBox), T = count(totalPairs)
  if (edited === 'boxes' && B === 0) {
    let next = row
    if (pairsPerBox?.by === BY_CALC) next = clearCell(next, 'pairsPerBox')
    if (totalPairs?.by === BY_CALC) next = clearCell(next, 'totalPairs')
    return next
  }
  if (edited === 'boxes' || edited === 'pairsPerBox') {
    const fromTotal = edited === 'boxes' && pairsPerBox?.by === BY_CALC && totalPairs && totalPairs.by !== BY_CALC && T > 0
    if (!fromTotal) {
      if (B > 0 && P > 0) return totalPairs ? putCount(row, 'totalPairs', totalPairs, B * P, 'посчитано: коробок × пар в коробке') : row
      if (totalPairs?.by === BY_CALC) return clearCell(row, 'totalPairs')
      if (edited === 'pairsPerBox') return row
    }
  }
  if ((edited !== 'totalPairs' && edited !== 'boxes') || B <= 0 || T <= 0 || !totalPairs) return row
  if (T % B !== 0) {
    // Значения не меняем: человек сам решит, что неверно — итого или коробки.
    const { by: _by, ...rest } = totalPairs
    return { ...row, cells: { ...row.cells, totalPairs: { ...rest, status: 'ask', note: `итого ${T} не делится на ${B} ${plural(B, 'коробку', 'коробки', 'коробок')}` } } }
  }
  if (!pairsPerBox) return row
  const next = putCount(row, 'pairsPerBox', pairsPerBox, T / B, 'посчитано: итого ÷ коробок')
  const total = next.cells.totalPairs
  if (total?.status !== 'ask') return next
  const { note: _note, ...rest } = total
  return { ...next, cells: { ...next.cells, totalPairs: { ...rest, status: 'fixed' } } }
}

// Правка ячейки key значением value (value уже очищено вызывающим). Любая правка — одиночная и массовая (в будущем
// весь столбец, незаполненные, диапазон) — идёт через applyEdit, чтобы пересчёт количеств шёл в каждой строке.
// Источник, варианты и пояснение ячейки остаются. Ячейки нет — та же строка.
export function applyEdit(row: MarkingRow, key: string, value: string, by: string = BY_HUMAN): MarkingRow {
  const cell = row.cells[key]
  if (!cell) return row
  return recountRow({ ...row, cells: { ...row.cells, [key]: { ...cell, value, status: 'fixed', by } } }, key)
}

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
export function applyDecision<T extends MarkingResult>(result: T, field: string, source: string, from: string, value: string): T {
  const key = sourceKey(source)
  return {
    ...result,
    rows: result.rows.map((row) => sameAs(row.cells[field], key, from) ? applyEdit(row, field, value) : row),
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

// Новый результат: значение человека в поле field только у строк файла sourceRows (правка по замечанию проверки).
export function applyToRows<T extends MarkingResult>(result: T, field: string, sourceRows: number[], value: string): T {
  const wanted = new Set(sourceRows)
  return {
    ...result,
    rows: result.rows.map((row) => wanted.has(row.sourceRow) ? applyEdit(row, field, value) : row),
  }
}

// Таблица для вставки на m-ark.asia по Ctrl+V — как диапазон из Excel: заголовки сайта первой строкой, ячейки через
// табуляцию, строки через \r\n (и в конце). Табуляция или перевод строки внутри значения сломали бы сетку — пробел.
const clip = (text: string) => text.replace(/\r\n|[\t\r\n]/g, ' ')
export function toClipboardText(result: MarkingResult): string {
  const lines = [result.fields.map((field) => clip(field.title)), ...result.rows.map((row) => result.fields.map((field) => clip(row.cells[field.key]?.value ?? '')))]
  return lines.map((line) => `${line.join('\t')}\r\n`).join('')
}
