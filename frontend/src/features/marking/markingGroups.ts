import { plural } from '@/shared/lib/plural'
import { MarkingCell, MarkingRemark, MarkingResult, MarkingRow } from './markingApi'

// Текст из файла без учёта регистра, ё и лишних пробелов — так же, как сервер сравнивает запомненные решения (marking.NormKey).
export const sourceKey = (source: string) => source.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Кто решил ячейку (cell.by): правка человека в этой таблице — ставит frontend (applyEdit), сервер хранит как есть.
export const BY_HUMAN = 'человек'
// Ответ, запомненный из прошлых файлов: ставит сервер при разборе (status fixed, note «по прошлому решению»).
// Это не правка человека: не зелёный (isGreenFix), в фильтр «Правки человека» не входит.
export const BY_MEMORY = 'решение'
// Значение посчитано правилом маркировок (сервер; у таких ячеек ещё from «по правилу»).
export const isByRule = (cell: MarkingCell) => cell.by === 'правило' || Boolean(cell.from?.startsWith('по правилу'))
// Значение посчитано из соседних количеств после правки человека.
export const BY_CALC = 'расчёт'

// Число из ячейки количества — как parseCount на сервере: только цифры (пробелы внутри убираются), не больше миллиона;
// пустое или не число — 0 (все проверки ниже требуют > 0).
export function count(cell: MarkingCell | undefined): number {
  const text = (cell?.value ?? '').trim().replace(/ /g, '')
  const n = /^\d+$/.test(text) ? Number(text) : 0
  return n <= 1_000_000 ? n : 0
}

// Посчитанное значение в ячейку; уже такое же — строку не трогаем (не перекрашиваем «ok» зря), кроме вопроса:
// совпадение снимает расхождение, из-за которого он стоял. Причина нужна только вопросу — убираем.
function putCount(row: MarkingRow, key: string, cell: MarkingCell, n: number, note: string): MarkingRow {
  const value = String(n)
  if (value === cell.value && cell.status !== 'ask') return row
  const { reason: _reason, ...rest } = cell
  return { ...row, cells: { ...row.cells, [key]: { ...rest, value, status: 'fixed', by: BY_CALC, note } } }
}

// Пустая ячейка без отметок «кто решил», пояснения и причины вопроса; источник и варианты остаются. Ячейки нет — та же строка.
function clearCell(row: MarkingRow, key: string): MarkingRow {
  const cell = row.cells[key]
  if (!cell) return row
  const { by: _by, note: _note, reason: _reason, ...rest } = cell
  return { ...row, cells: { ...row.cells, [key]: { ...rest, value: '', status: 'ok' } } }
}

// Пересчёт количеств после правки поля edited (по мотивам countCells на сервере):
// 0) коробки очищены (или не число) — посчитанные из них пары в коробке и итого очищаются (они уже неверны);
//    итого очищено (или не число) — посчитанные из него пары в коробке очищаются;
// 1) коробки или пары в коробке → итого = коробок × пар; одно из них пусто — посчитанное раньше итого очищается,
//    итого человека не трогаем; пары в коробке были посчитаны из итого человека — смена коробок пересчитывает пары
//    (правило 2), а не затирает итого;
// 2) итого (или коробки при пустых парах в коробке) → пар в коробке = итого ÷ коробок; не делится — вопрос на итого
//    с причиной 'boxes', как сервер (parse.go), пары в коробке не трогаем; когда пары в коробке посчитаны из итого
//    без остатка, снимается только вопрос с причиной 'boxes' — вопросы с другой причиной или без неё (например,
//    сервер не прочитал число) остаются.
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
  if (edited === 'totalPairs' && T === 0) return pairsPerBox?.by === BY_CALC ? clearCell(row, 'pairsPerBox') : row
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
    return { ...row, cells: { ...row.cells, totalPairs: { ...rest, status: 'ask', reason: 'boxes', note: `итого ${T} не делится на ${B} ${plural(B, 'коробку', 'коробки', 'коробок')}` } } }
  }
  if (!pairsPerBox) return row
  const next = putCount(row, 'pairsPerBox', pairsPerBox, T / B, 'посчитано: итого ÷ коробок')
  const total = next.cells.totalPairs
  if (total?.status !== 'ask' || total.reason !== 'boxes') return next
  const { note: _note, reason: _reason, ...rest } = total
  return { ...next, cells: { ...next.cells, totalPairs: { ...rest, status: 'fixed' } } }
}

// Правка ячейки key значением value (value уже очищено вызывающим). Любая правка — одиночная и массовая (в будущем
// весь столбец, незаполненные, диапазон) — идёт через applyEdit, чтобы пересчёт количеств шёл в каждой строке.
// Источник, варианты и пояснение ячейки остаются, причина вопроса и замена ИИ по фото (was) — нет. Ячейки нет — та же строка.
export function applyEdit(row: MarkingRow, key: string, value: string, by: string = BY_HUMAN): MarkingRow {
  const cell = row.cells[key]
  if (!cell) return row
  const { reason: _reason, was: _was, ...rest } = cell
  return recountRow({ ...row, cells: { ...row.cells, [key]: { ...rest, value, status: 'fixed', by } } }, key)
}

// Очистка ячейки поля сайта (Delete): как applyEdit с пустым значением (пересчёт количеств тот же), но ячейка — снова
// вопрос, а не правка человека (by нет): иначе пустое поле выпало бы из вопросов и ушло на сайт пустым.
export function clearToAsk(row: MarkingRow, key: string): MarkingRow {
  const next = applyEdit(row, key, '')
  const cell = next.cells[key]
  if (!cell) return row
  const { by: _by, ...rest } = cell
  return { ...next, cells: { ...next.cells, [key]: { ...rest, status: 'ask' } } }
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

// Сервер запоминает по паре «поле + текст» без значения — ответ годится для запоминания, только когда он подходит
// всем ячейкам с этим текстом: та же ошибка ещё где-то или текст в поле единственный.
export const rememberFits = (result: MarkingResult, field: string, source: string, value: string): boolean =>
  sameCells(result, field, source, value) > 1 || sourceCells(result, field, source) === 1

// Сколько ячеек: human — зелёные правки (человек или расчёт, isGreenFix), auto — прочие исправления (словарь),
// ai — решено ИИ, ask — ждёт ответа.
export function countStatuses(result: MarkingResult) {
  const counts = { human: 0, auto: 0, ai: 0, ask: 0 }
  for (const row of result.rows) {
    for (const cell of Object.values(row.cells)) {
      if (cell.status === 'fixed') counts[isGreenFix(cell) ? 'human' : 'auto']++
      else if (cell.status !== 'ok') counts[cell.status]++
    }
  }
  return counts
}

// Варианты выпадающего списка: сначала предложенные в их порядке, потом остальные из списка сайта, без повторов.
// Список сайта показываем по алфавиту, чтобы «Замша, Велюр…» не стояли после «Т».
export function selectOptions(suggested: string[] = [], all: string[] = []): string[] {
  const first = new Set(suggested)
  const rest = [...new Set(all)].filter((option) => !first.has(option)).sort((a, b) => a.localeCompare(b, 'ru'))
  return [...first, ...rest]
}

export type RemarkGroup = { key: string; field: string; value: string; suggestion?: string; rows: number[]; texts: string[]; byPhoto: boolean; indexes: number[] }
// Замечания проверки с одинаковыми полем, текущим значением (ячейка поля в первой строке замечания; строки нет — '')
// и предложением — одна группа. Строки группы — в порядке таблицы, строки не из таблицы — в конце в порядке появления;
// тексты без повторов в порядке появления; indexes — индексы замечаний в remarks. Порядок групп — по первому замечанию.
export function groupRemarks(result: MarkingResult, remarks: MarkingRemark[]): RemarkGroup[] {
  const order = new Map(result.rows.map((row, i) => [row.sourceRow, i]))
  const groups = new Map<string, RemarkGroup>()
  remarks.forEach((remark, index) => {
    const at = order.get(remark.rows[0])
    const value = (at === undefined ? undefined : result.rows[at].cells[remark.field]?.value) ?? ''
    const key = `${remark.field}\u0000${value}\u0000${remark.suggestion ?? ''}`
    let group = groups.get(key)
    if (!group) {
      group = { key, field: remark.field, value, suggestion: remark.suggestion, rows: [], texts: [], byPhoto: false, indexes: [] }
      groups.set(key, group)
    }
    group.rows.push(...remark.rows)
    group.texts.push(remark.text)
    group.byPhoto ||= remark.byPhoto === true
    group.indexes.push(index)
  })
  return [...groups.values()].map((group) => {
    const rows = [...new Set(group.rows)]
    const inTable = rows.filter((r) => order.has(r)).sort((a, b) => order.get(a)! - order.get(b)!)
    return { ...group, rows: [...inTable, ...rows.filter((r) => !order.has(r))], texts: [...new Set(group.texts)] }
  })
}

// Все строки файла (sourceRow), по которым есть замечания.
export const remarkRowSet = (remarks: MarkingRemark[]) => new Set(remarks.flatMap((remark) => remark.rows))

// Замечания по ячейкам: `${sourceRow}|${field}` → тексты без повторов в порядке появления.
export function remarkCells(remarks: MarkingRemark[]): Map<string, string[]> {
  const cells = new Map<string, string[]>()
  for (const remark of remarks) {
    for (const row of remark.rows) {
      const key = `${row}|${remark.field}`
      const texts = cells.get(key) ?? []
      if (!texts.includes(remark.text)) texts.push(remark.text)
      cells.set(key, texts)
    }
  }
  return cells
}

// Ячейки полей правила маркировок (rule) из ответа сохранения — по sourceRow: их пересчитал сервер, это не правка
// человека. Сравнение по value/status/by/note; ячейки нет в ответе — остаётся своя. Ничего не изменилось — тот же объект.
const sameRuleCell = (a: MarkingCell | undefined, b: MarkingCell) =>
  a !== undefined && a.value === b.value && a.status === b.status && a.by === b.by && a.note === b.note
export function mergeRuleCells<T extends MarkingResult>(result: T, rows: MarkingRow[]): T {
  const keys = result.fields.filter((field) => field.rule).map((field) => field.key)
  const saved = new Map(rows.map((row) => [row.sourceRow, row.cells]))
  let changed = false
  const next = result.rows.map((row) => {
    const cells = saved.get(row.sourceRow)
    const fresh = cells ? keys.filter((key) => cells[key] && !sameRuleCell(row.cells[key], cells[key])) : []
    if (!cells || fresh.length === 0) return row
    changed = true
    return { ...row, cells: { ...row.cells, ...Object.fromEntries(fresh.map((key) => [key, cells[key]])) } }
  })
  return changed ? { ...result, rows: next } : result
}

// Зелёный — правка человека или расчёт; исправления словарём (by пустой) — без фона. Ответы, запомненные из прошлых
// файлов, сервер помечает by «решение» (BY_MEMORY, marking.go fromLearned) — у них свой вид, не зелёный.
export const isGreenFix = (cell: MarkingCell) => cell.status === 'fixed' && (cell.by === BY_HUMAN || cell.by === BY_CALC)

// Новый результат: значение человека в поле field только у строк файла sourceRows (правка по замечанию проверки).
export function applyToRows<T extends MarkingResult>(result: T, field: string, sourceRows: number[], value: string): T {
  const wanted = new Set(sourceRows)
  return {
    ...result,
    rows: result.rows.map((row) => wanted.has(row.sourceRow) ? applyEdit(row, field, value) : row),
  }
}

// Вопросы по полям в порядке result.fields: только поля, где они есть.
export function askByField(result: MarkingResult): { key: string; count: number }[] {
  return result.fields
    .map((field) => ({ key: field.key, count: result.rows.filter((row) => row.cells[field.key]?.status === 'ask').length }))
    .filter((item) => item.count > 0)
}

// F8 (dir 1) — следующий вопрос по столбцам: ниже from.index в столбце from.key; в столбце больше нет — первый вопрос
// следующего по result.fields столбца с вопросами; после последнего — по кругу с первого. Shift+F8 (dir -1) — зеркально:
// выше в том же столбце, потом последний вопрос предыдущего столбца с вопросами, по кругу. Порядок — по всем строкам
// таблицы, а не только видимым. Единственный вопрос — сама from — вернётся она. from null — первый вопрос первого
// столбца с вопросами. Вопросов нет — null.
export function stepAsk(result: MarkingResult, from: { index: number; key: string } | null, dir: 1 | -1): { index: number; key: string } | null {
  // Вопросы по столбцам: столбцы по порядку, в столбце строки сверху вниз; col — номер столбца в result.fields.
  const asks = result.fields.flatMap((field, col) => result.rows.flatMap((row, index) => row.cells[field.key]?.status === 'ask' ? [{ index, key: field.key, col }] : []))
  if (asks.length === 0) return null
  const pick = (ask: { index: number; key: string }) => ({ index: ask.index, key: ask.key })
  if (!from) return pick(asks[0])
  const at = result.fields.findIndex((field) => field.key === from.key)
  if (dir === 1) return pick(asks.find((ask) => ask.col > at || (ask.col === at && ask.index > from.index)) ?? asks[0])
  return pick([...asks].reverse().find((ask) => ask.col < at || (ask.col === at && ask.index < from.index)) ?? asks[asks.length - 1])
}

export type RowFilter = 'all' | 'ask' | 'fixed' | 'ai' | 'replaced' | 'remark'
// Строка подходит под фильтр: all — любая; remark — по строке есть замечание проверки (remarkRows);
// fixed — есть правка человека (зелёная ячейка, isGreenFix), исправления словарём не в счёт;
// replaced — ИИ по фото заменил значение из файла (непустой was);
// иначе есть хотя бы одна ячейка с таким статусом.
export function rowMatches(row: MarkingRow, filter: RowFilter, remarkRows?: ReadonlySet<number>): boolean {
  if (filter === 'remark') return remarkRows?.has(row.sourceRow) ?? false
  if (filter === 'fixed') return Object.values(row.cells).some(isGreenFix)
  if (filter === 'replaced') return Object.values(row.cells).some((cell) => !!cell.was)
  return filter === 'all' || Object.values(row.cells).some((cell) => cell.status === filter)
}

// Таблица для вставки на m-ark.asia по Ctrl+V — как диапазон из Excel: заголовки сайта первой строкой, ячейки через
// табуляцию, строки через \r\n (и в конце). Табуляция или перевод строки внутри значения сломали бы сетку — пробел.
// Поля правила маркировок (rule) сайт не принимает — только прежние столбцы.
const clip = (text: string) => text.replace(/\r\n|[\t\r\n]/g, ' ')
export function toClipboardText(result: MarkingResult): string {
  const fields = result.fields.filter((field) => !field.rule)
  const lines = [fields.map((field) => clip(field.title)), ...result.rows.map((row) => fields.map((field) => clip(row.cells[field.key]?.value ?? '')))]
  return lines.map((line) => `${line.join('\t')}\r\n`).join('')
}

export type AskGroup = { key: string; field: string; text: string; note: string; value: string; indexes: number[] }
// Вопросы, на которые отвечают разом: вопрос количеств (reason boxes/sizes) — каждый сам по себе; поле правила — по
// пояснению; пустой текст в файле — один на поле; иначе тот же текст (sourceKey) и то же значение, как sameAs.
// text, note, value — первой ячейки; indexes — индексы в result.rows по возрастанию. Порядок — по result.fields,
// в поле — сначала большие группы, при равенстве — по первому появлению.
export function askGroups(result: MarkingResult): AskGroup[] {
  return result.fields.flatMap((field) => {
    const groups = new Map<string, AskGroup>()
    result.rows.forEach((row, index) => {
      const cell = row.cells[field.key]
      if (cell?.status !== 'ask') return
      const text = sourceKey(cell.source)
      const key = cell.reason === 'boxes' || cell.reason === 'sizes' ? `${field.key}\u0000#${index}`
        : field.rule ? `${field.key}\u0000note\u0000${cell.note ?? ''}`
          : text === '' ? `${field.key}\u0000` : `${field.key}\u0000${text}\u0000${cell.value}`
      let group = groups.get(key)
      if (!group) groups.set(key, group = { key, field: field.key, text: cell.source, note: cell.note ?? '', value: cell.value, indexes: [] })
      group.indexes.push(index)
    })
    return [...groups.values()].sort((a, b) => b.indexes.length - a.indexes.length)
  })
}

export type ColumnFilter = { field: string; by: 'source' | 'value'; values?: ReadonlySet<string>; contains?: string; asksOnly?: boolean }
// Строка подходит под фильтр столбца: есть ячейка поля; текст (в файле или значение, по sourceKey) входит в values
// (набор ключей sourceKey; пустой — ничего не подходит, не задан — любой) и содержит contains; asksOnly — только вопросы.
export function matchesColumnFilter(row: MarkingRow, filter: ColumnFilter): boolean {
  const cell = row.cells[filter.field]
  if (!cell) return false
  const text = sourceKey(filter.by === 'source' ? cell.source : cell.value)
  return (!filter.values || filter.values.has(text)) && text.includes(sourceKey(filter.contains ?? '')) &&
    (!filter.asksOnly || cell.status === 'ask')
}

export type FilterOption = { key: string; text: string; cells: number; asks: number }
// Разные значения столбца (по sourceKey) для фильтра: text — первое встреченное написание, cells — сколько ячеек,
// asks — сколько из них вопросы. Строки без ячейки поля пропускаются. Сначала частые, при равенстве — по появлению.
export function filterOptions(result: MarkingResult, field: string, by: 'source' | 'value'): FilterOption[] {
  const options = new Map<string, FilterOption>()
  for (const row of result.rows) {
    const cell = row.cells[field]
    if (!cell) continue
    const text = by === 'source' ? cell.source : cell.value
    const key = sourceKey(text)
    const option = options.get(key) ?? { key, text, cells: 0, asks: 0 }
    option.cells++
    if (cell.status === 'ask') option.asks++
    options.set(key, option)
  }
  return [...options.values()].sort((a, b) => b.cells - a.cells)
}

// Одно значение в строки indexes (индексы в result.rows, повторы считаются один раз) через applyToRows. Пустое значение
// в несколько строк не ставим — всё пропущено. Подходят строки с ячейкой поля, в поле правила — только вопросы
// (пустая ok-ячейка ждёт данных строки, правка человека навсегда закрыла бы её от пересчёта сервером); остальные — skipped. Ничего не подошло — тот же объект.
export function fillRows<T extends MarkingResult>(result: T, field: string, indexes: number[], value: string): { result: T; filled: number; skipped: number } {
  const unique = [...new Set(indexes)]
  const text = value.trim()
  if (text === '' && unique.length > 1) return { result, filled: 0, skipped: unique.length }
  const rule = result.fields.some((item) => item.key === field && item.rule)
  const rows = unique.map((i) => result.rows[i]).filter((row) => {
    const cell = row?.cells[field]
    return cell !== undefined && (!rule || cell.status === 'ask')
  })
  return {
    result: rows.length > 0 ? applyToRows(result, field, rows.map((row) => row.sourceRow), text) : result,
    filled: rows.length,
    skipped: unique.length - rows.length,
  }
}

export type RememberCheck = { ok: true } | { ok: false; reason: string }
// Можно ли запомнить ответ для строк indexes на следующие файлы: поле-список не правила, у всех выбранных ячеек один
// непустой текст в файле, выбраны все вопросы с этим текстом и ответ годится для всех ячеек с ним (rememberFits).
export function canRemember(result: MarkingResult, field: string, indexes: number[]): RememberCheck {
  const info = result.fields.find((item) => item.key === field)
  if (info?.rule) return { ok: false, reason: 'поле правила' }
  if (!info?.options) return { ok: false, reason: 'не поле-список' }
  const cells = indexes.map((i) => result.rows[i]?.cells[field]).filter((cell): cell is MarkingCell => cell !== undefined)
  if (indexes.length === 0 || cells.length < indexes.length) return { ok: false, reason: 'нет ячеек' }
  const keys = new Set(cells.map((cell) => sourceKey(cell.source)))
  if (keys.size > 1) return { ok: false, reason: 'разные тексты в файле' }
  const [key] = keys
  if (key === '') return { ok: false, reason: 'в файле пусто' }
  const chosen = new Set(indexes)
  const missed = result.rows.some((row, i) => {
    const cell = row.cells[field]
    return !chosen.has(i) && cell?.status === 'ask' && sourceKey(cell.source) === key
  })
  if (missed) return { ok: false, reason: 'выбраны не все строки с этим текстом' }
  if (!rememberFits(result, field, cells[0].source, cells[0].value)) return { ok: false, reason: 'этот текст в файле с разными значениями' }
  return { ok: true }
}

// Значения, которые человек (by BY_HUMAN) уже поставил ячейкам поля field с тем же текстом из файла (sourceKey), что у
// строк indexes, — не считая самих indexes и вопросов; совпадающие с value (выбранное значение) не считаются, пустое
// value — считаются все. Для предупреждения у галочки «Запомнить»: запомненный ответ разойдётся с этими правками.
// У indexes разный или пустой текст — пусто. Порядок — по убыванию числа ячеек, при равенстве — по первому появлению.
export function humanValues(result: MarkingResult, field: string, indexes: number[], value: string): { value: string; count: number }[] {
  const keys = new Set(indexes.map((i) => sourceKey(result.rows[i]?.cells[field]?.source ?? '')))
  const [key] = keys
  if (keys.size !== 1 || !key) return []
  const chosen = new Set(indexes)
  const picked = value.trim()
  const counts = new Map<string, number>()
  result.rows.forEach((row, i) => {
    const cell = row.cells[field]
    const text = cell?.value.trim() ?? ''
    if (!cell || chosen.has(i) || cell.status === 'ask' || cell.by !== BY_HUMAN || !text || text === picked || sourceKey(cell.source) !== key) return
    counts.set(text, (counts.get(text) ?? 0) + 1)
  })
  // sort устойчивая: при равенстве остаётся порядок появления.
  return [...counts].map(([text, count]) => ({ value: text, count })).sort((a, b) => b.count - a.count)
}

// Следующая группа вопросов (groups — из askGroups, только нерешённые; fields — ключи полей по result.fields):
// после current по кругу (единственная — она сама); current решена — первая группа того же поля, нет — следующего
// поля с вопросами, нет — первая. current null — первая. Групп нет — null.
export function nextGroup(groups: AskGroup[], current: { key: string; field: string } | null, fields: string[]): AskGroup | null {
  if (groups.length === 0) return null
  if (!current) return groups[0]
  const i = groups.findIndex((group) => group.key === current.key)
  if (i >= 0) return groups[(i + 1) % groups.length]
  const at = fields.indexOf(current.field)
  return groups.find((group) => group.field === current.field) ?? groups.find((group) => fields.indexOf(group.field) > at) ?? groups[0]
}

// Пункт вкладки «Вопросы» — одно решение: у обычного поля — одна группа askGroups; у «Нет в правиле» — все группы полей
// правила с одним пояснением (note без пробелов по краям), groups — по result.fields. label — первая строка, note — причина
// второй строкой, count — ячеек (поле) или разных строк (правило), qty — вопрос количеств, combo — пункт правила про
// сочетание верха и вида обуви, которого нет в правиле.
export type PanelItem = { key: string; label: string; note: string; count: number; qty: boolean; combo: boolean; groups: AskGroup[] }
// Карточка вкладки: поле или одна «Нет в правиле» на все поля правила (fields — затронутые, по result.fields);
// rows — разных строк с вопросами карточки.
export type PanelCard = { kind: 'field'; key: string; title: string; rows: number; items: PanelItem[] }
  | { kind: 'rule'; key: string; fields: string[]; title: string; rows: number; items: PanelItem[] }

// Пояснения сервера к полям правила (marking/rules.go): сочетание верха и вида — метка «X + Y» без второй строки; иначе
// метка — текст до первого «: » или «; » (что раньше), note — после него («впишите вместо «?»» и т. п.); разделителя
// нет — весь текст в метке. Пустое пояснение — «нет значения по правилу».
const RULE_COMBO = /^В правиле нет сочетания «(.+)» \+ «(.+)»: укажите вручную$/
function ruleText(note: string): Pick<PanelItem, 'label' | 'note' | 'combo'> {
  const combo = RULE_COMBO.exec(note)
  if (combo) return { label: `${combo[1]} + ${combo[2]}`, note: '', combo: true }
  if (note === '') return { label: 'нет значения по правилу', note: '', combo: false }
  const at = /: |; /.exec(note)
  return at ? { label: note.slice(0, at.index), note: note.slice(at.index + 2), combo: false } : { label: note, note: '', combo: false }
}

// Карточки вкладки «Вопросы» из групп askGroups (groups — по этой таблице). Обычное поле — своя карточка, пункт — группа
// («текст» из файла, «(пусто)», у вопроса количеств — «Строка N»); поля правила — одна карточка, пункт — одно пояснение
// во всех полях правила (одни и те же сочетания не повторяются в каждом столбце). Карточки полей — по убыванию строк,
// «Нет в правиле» — последней (сначала то, без чего не скопировать на сайт); пункты — по убыванию count; при равенстве у
// поля — порядок групп (как askGroups), у правила — по наименьшей строке среди всех его групп (не зависит от того,
// какое поле правила сейчас первое с вопросами).
export function panelItems(result: MarkingResult, groups: AskGroup[]): PanelCard[] {
  const cards: PanelCard[] = []
  let rule: Extract<PanelCard, { kind: 'rule' }> | null = null
  const byNote = new Map<string, PanelItem>()
  for (const field of result.fields) {
    const own = groups.filter((group) => group.field === field.key)
    if (own.length === 0) continue
    if (field.rule) {
      if (!rule) cards.push(rule = { kind: 'rule', key: 'rule', fields: [], title: 'Нет в правиле', rows: 0, items: [] })
      rule.fields.push(field.key)
      for (const group of own) {
        const note = group.note.trim()
        let item = byNote.get(note)
        if (!item) {
          byNote.set(note, item = { key: `rule\u0000${note}`, ...ruleText(note), count: 0, qty: false, groups: [] })
          rule.items.push(item)
        }
        item.groups.push(group)
      }
      continue
    }
    const items = own.map((group): PanelItem => {
      const reason = result.rows[group.indexes[0]]?.cells[field.key]?.reason
      const qty = reason === 'boxes' || reason === 'sizes'
      const text = group.text.trim()
      return {
        key: group.key, label: qty ? `Строка ${group.indexes[0] + 1}` : text ? `«${text}»` : '(пусто)',
        note: qty ? group.note.trim() || 'количества не сходятся' : group.note.trim(),
        count: group.indexes.length, qty, combo: false, groups: [group],
      }
    })
    cards.push({ kind: 'field', key: field.key, title: field.title, rows: items.reduce((sum, item) => sum + item.count, 0), items })
  }
  const rowsOf = (items: PanelItem[]) => new Set(items.flatMap((item) => item.groups.flatMap((group) => group.indexes))).size
  if (rule) {
    for (const item of rule.items) item.count = rowsOf([item])
    rule.rows = rowsOf(rule.items)
  }
  // sort устойчивая: при равенстве у поля остаётся порядок групп, у правила — по первой строке пункта.
  const firstRow = (item: PanelItem) => Math.min(...item.groups.flatMap((group) => group.indexes))
  for (const card of cards) card.items.sort((a, b) => b.count - a.count || (card.kind === 'rule' ? firstRow(a) - firstRow(b) : 0))
  return cards.sort((a, b) => Number(a.kind === 'rule') - Number(b.kind === 'rule') || b.rows - a.rows)
}

// Решений во вкладке «Вопросы» — пунктов всех карточек (пункт правила — одно решение на все его поля).
export const countDecisions = (cards: PanelCard[]) => cards.reduce((sum, card) => sum + card.items.length, 0)

// Следующее решение после заполнения группы done — по порядку вкладки «Вопросы». before — карточки panelItems до
// заполнения, after — после. Ищем пункт before, в группах которого done (по group.key); не нашли (заполняли не решение) —
// null, пусть решает вызывающий. Пункт правила, у которого в after остался пункт с тем же key (то же пояснение ещё в
// других полях), — его первая группа (самое левое по result.fields поле с вопросом). Иначе — первый пункт before после
// найденного (плоским порядком по карточкам), который есть в after, — его первая группа; такого нет — по кругу первый
// пункт after; after пуст — null. Обычное поле заново не открываем, даже если пункт остался (часть строк сняли
// Ctrl+щелчком): идём к следующему, как nextGroup.
export function nextPanelGroup(before: PanelCard[], after: PanelCard[], done: AskGroup): AskGroup | null {
  const flat = (cards: PanelCard[]) => cards.flatMap((card) => card.items.map((item) => ({ rule: card.kind === 'rule', item })))
  const was = flat(before)
  const at = was.findIndex(({ item }) => item.groups.some((group) => group.key === done.key))
  if (at < 0) return null
  const left = new Map(flat(after).map(({ item }) => [item.key, item]))
  if (left.size === 0) return null
  const same = was[at].rule ? left.get(was[at].item.key) : undefined
  const next = same ?? was.slice(at + 1).map(({ item }) => left.get(item.key)).find(Boolean) ?? left.values().next().value
  return next?.groups[0] ?? null
}

// Столбцы, видимые сразу: артикул и бренд всегда, плюс поля с вопросами; в порядке result.fields.
export function initialFields(result: MarkingResult): string[] {
  return result.fields
    .filter((field) => field.key === 'article' || field.key === 'brand' || result.rows.some((row) => row.cells[field.key]?.status === 'ask'))
    .map((field) => field.key)
}
