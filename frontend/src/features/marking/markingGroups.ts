import { plural } from '@/shared/lib/plural'
import { CodePath, MarkingCell, MarkingField, MarkingFile, MarkingRemark, MarkingResult, MarkingRow } from './markingApi'
import { Shipment, itemState } from './shipmentsApi'

// Текст из файла без учёта регистра, ё и лишних пробелов (как marking.NormKey на сервере).
export const sourceKey = (source: string) => source.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Кто решил ячейку (cell.by): правка человека в этой таблице — ставит frontend (applyEdit), сервер хранит как есть.
export const BY_HUMAN = 'человек'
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

// Количество из набранного текста — ровно как parseCount на сервере (в отличие от count читает и «8.0», «16,00»):
// целое от 0 до миллиона; не число — null.
export function parseCount(text: string): number | null {
  const digits = text.trim().replace(/ /g, '').replace(/^([^.,]*)[.,]0{1,2}$/, '$1')
  const n = /^[+-]?\d+$/.test(digits) ? Number(digits) : -1
  return n >= 0 && n <= 1_000_000 ? n : null
}

// Размерный ряд — как sizeTokens и parseSizeToken на сервере (rules.go): части «размер-количество» через запятую,
// тире любой длины, размеры 10–50, количество больше нуля; «36-41» (похоже на диапазон) читается, только если сумма
// совпала с одним из totals (пар в коробке, итого пар). Какая-то часть не читается — null; пусто — без частей.
// lo, hi — границы размера («40-41» — 40 и 41).
export function readSizes(text: string, totals: string[]): { sizes: { label: string; lo: number; hi: number; qty: number }[]; sum: number } | null {
  const parts = text.replace(/[\t\n\f\r ]*[-–—][\t\n\f\r ]*/g, '-').split(',').map((part) => part.trim()).filter(Boolean)
  const tokens = parts.flatMap((part) => {
    const match = part.match(/^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?-(\d+)$/)
    if (!match) return []
    const first = Number(match[1]), second = Number(match[2] ?? match[1]), qty = Number(match[3])
    if (qty <= 0 || !Number.isSafeInteger(qty) || Math.min(first, second) < 10 || Math.max(first, second) > 50) return []
    return [{ label: match[2] ? `${match[1]}-${match[2]}` : match[1], lo: Math.min(first, second), hi: Math.max(first, second), qty, ambiguous: !match[2] && qty > first && qty <= 50 }]
  })
  const sum = tokens.reduce((total, token) => total + token.qty, 0)
  if (tokens.length < parts.length || (tokens.some((token) => token.ambiguous) && !totals.some((total) => parseCount(total) === sum))) return null
  return { sizes: tokens, sum }
}

// Размерный ряд text на все коробки строки: ряд одной коробки (сумма × коробок = итого) умножается на коробки.
// boxesChanged — сменили число коробок: ряд, посчитанный на прежние, пересчитывается на новые. Иначе — как есть.
export function fullSizes(row: MarkingRow, text: string, boxesChanged = false): string {
  const value = (key: string) => row.cells[key]?.value ?? ''
  const boxes = parseCount(value('boxes')), total = parseCount(value('totalPairs'))
  const read = readSizes(text, [value('pairsPerBox'), value('totalPairs')])
  if (!read?.sum || !boxes || !total || read.sum === total) return text
  // На сколько коробок ряд записан сейчас.
  const was = read.sum * boxes / total
  if (was !== 1 && !(boxesChanged && Number.isInteger(was) && read.sizes.every(({ qty }) => qty % was === 0))) return text
  return read.sizes.map(({ label, qty }) => `${label}-${qty / was * boxes}`).join(', ')
}

// Строка подсказки под полем: ok — сошлось (галочка), warn — предупреждение (сохранить не мешает).
export type HintLine = { text: string; tone?: 'ok' | 'warn' }
const pairs = (n: number) => `${n} ${plural(n, 'пара', 'пары', 'пар')}`

// Что писать в поле окошка (над полем) и пример (серым в пустом поле). Своего текста нет (списки, ТН ВЭД) — null.
export function cellHelp(key: string): { text: string; example: string } | null {
  switch (key) {
    case 'article': return { text: 'Впишите только артикул, без марки и лишних слов', example: 'Например, F25-Q65053-2' }
    case 'heel': return { text: 'Впишите высоту каблука. Можно оставить пустым', example: 'Например, 3 см' }
    case 'sizes': return { text: 'Впишите размер, тире и число пар. Размеры — через запятую', example: 'Например, 40-1, 41-2, 42-1' }
    case 'boxes': return { text: 'Впишите, сколько коробок в этой строке', example: 'Например, 4' }
    case 'pairsPerBox': return { text: 'Впишите, сколько пар в одной коробке', example: 'Например, 8' }
    case 'totalPairs': return { text: 'Впишите, сколько всего пар: коробки × пары в коробке', example: 'Например, 32' }
    case 'conformityMark': return { text: 'Впишите знак соответствия. Знака нет — «Нет»', example: 'Например, Нет' }
    case 'document': return { text: 'Впишите вид документа, номер и срок действия', example: 'Например, Декларация ЕАЭС № …' }
    // Реквизиты для сайта ищутся по точному названию (toClipboardText).
    case 'producer': return { text: 'Впишите название точно как в правиле, иначе на сайт не попадут налоговый номер и адрес', example: 'Название компании' }
    case 'kpved': return { text: 'Впишите код КП ВЭД: 6 цифр с точками', example: 'Например, 15.20.13' }
    case 'gpc': return { text: 'Впишите код GPC: 8 цифр', example: 'Например, 10001076' }
    default: return null
  }
}

// Строки под текстовым полем окошка: как понято набранное (text) и что в нём не так. row — открытая строка; many — ответ
// пойдёт и в другие строки, у них свои количества: с итого и коробками не сверяем. Сказать нечего — пусто. Формат кодов —
// как у проверки самого правила (rules.go: kpvedRe, gpcRe).
export function cellHint(key: string, text: string, row?: MarkingRow, many = false): HintLine[] {
  const value = (field: string) => row?.cells[field]?.value ?? ''
  const boxes = parseCount(value('boxes')) ?? 0, perBox = parseCount(value('pairsPerBox')) ?? 0, total = parseCount(value('totalPairs')) ?? 0
  const typed = text.trim()
  switch (key) {
    case 'kpved': return typed && !/^\d{2}\.\d{2}\.\d{2}$/.test(typed) ? [{ text: 'Нужен код вида 15.20.13', tone: 'warn' }] : []
    case 'gpc': return typed && !/^\d{8}$/.test(typed) ? [{ text: /\D/.test(typed) ? 'В коде могут быть только цифры' : `В коде должно быть 8 цифр, сейчас ${typed.length}`, tone: 'warn' }] : []
    case 'boxes': case 'pairsPerBox': case 'totalPairs':
      if (typed && parseCount(text) === null) return [{ text: 'Нужно только число, например 4', tone: 'warn' }]
      // Набрано верно — подсказывать нечего.
      return key === 'totalPairs' && !many && boxes && perBox && parseCount(text) !== boxes * perBox ? [{ text: `В этой строке: ${boxes} × ${perBox} = ${boxes * perBox}` }] : []
    case 'sizes': {
      // Ряд одной коробки сохранится умноженным на коробки (applyEdit) — таким и показываем.
      const read = readSizes(row && !many ? fullSizes(row, text) : text, [value('pairsPerBox'), value('totalPairs')])
      if (!read) return [{ text: 'Не понятно, сколько пар. Напишите так: 40-1, 41-2, 42-1', tone: 'warn' }]
      const { sizes, sum } = read
      if (sizes.length === 0) return []
      const summary: HintLine = many || !total ? { text: `Всего ${pairs(sum)}` }
        : sum === total ? { text: `Всего ${sum}, как в «Итого пар»`, tone: 'ok' }
          : { text: `По размерам ${pairs(sum)}, а итого ${total}`, tone: 'warn' }
      return [{ text: sizes.map(({ label, qty }) => `${label} — ${pairs(qty)}`).join(' · ') }, summary]
    }
    default: return []
  }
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
// Нечего считать или коды строке уже выданы (locked) — та же строка.
export function recountRow(row: MarkingRow, edited: string): MarkingRow {
  if (row.locked) return row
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
// Размерный ряд после правки количеств — на все коробки (fullSizes); вопрос остаётся вопросом, строка с кодами — как есть.
export function applyEdit(row: MarkingRow, key: string, value: string, by: string = BY_HUMAN): MarkingRow {
  const cell = row.cells[key]
  if (!cell) return row
  const { reason: _reason, was: _was, ...rest } = cell
  const text = key === 'sizes' && !row.locked ? fullSizes(row, value) : value
  const next = recountRow({ ...row, cells: { ...row.cells, [key]: { ...rest, value: text, status: 'fixed', by } } }, key)
  const sizes = next.cells.sizes
  if (row.locked || !sizes || !['boxes', 'pairsPerBox', 'totalPairs'].includes(key)) return next
  const full = fullSizes(next, sizes.value, key === 'boxes')
  if (full === sizes.value) return next
  const boxes = parseCount(next.cells.boxes.value)
  return { ...next, cells: { ...next.cells, sizes: sizes.status === 'ask' ? { ...sizes, value: full }
    : { ...sizes, value: full, status: 'fixed', by: BY_CALC, note: `посчитано: ряд одной коробки × ${boxes}` } } }
}

// Очистка ячейки поля сайта (Delete): как applyEdit с пустым значением (пересчёт количеств тот же), но ячейка — снова
// вопрос, а не правка человека (by нет): иначе пустое поле выпало бы из вопросов и ушло на сайт пустым.
// «Наименование» (name) и «Высота каблука» (heel) могут быть пустыми: очистка — просто пустая ячейка, не вопрос.
export function clearToAsk(row: MarkingRow, key: string): MarkingRow {
  if (key === 'name' || key === 'heel') return clearCell(row, key)
  const next = applyEdit(row, key, '')
  const cell = next.cells[key]
  if (!cell) return row
  const { by: _by, ...rest } = cell
  return { ...next, cells: { ...next.cells, [key]: { ...rest, status: 'ask' } } }
}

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
    // Текстовое поле (артикул, размерный ряд, итого) у каждой строки своё — такие замечания в группу не складываем:
    // «Изменить» записало бы одно значение во все строки.
    const own = result.fields.find((field) => field.key === remark.field)?.options ? '' : `\u0000${remark.rows.join(',')}`
    const key = `${remark.field}\u0000${value}\u0000${remark.suggestion ?? ''}${own}`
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

// Строка с кодами (locked) закрыта целиком: индекс первой такой строки в rows, которой в next (по sourceRow) нет или у
// которой там другое значение хоть одной ячейки; нет — -1. Статус и пометки ячейки — не изменение.
export function lockedChange(rows: MarkingRow[], next: MarkingRow[]): number {
  const after = new Map(next.map((row) => [row.sourceRow, row]))
  return rows.findIndex((row) => {
    if (!row.locked) return false
    const to = after.get(row.sourceRow)
    return !to || (to !== row && Object.keys({ ...row.cells, ...to.cells }).some((key) => (to.cells[key]?.value ?? '') !== (row.cells[key]?.value ?? '')))
  })
}

// Статус строк из ответа сохранения (stage, stageNote, marks, locked, правка после кодов — edit, editNote, added) — по sourceRow: его знает только сервер (строку, удалённую
// и возвращённую отменой, он хранит как новую — без статуса и кодов). Полей у строки в ответе нет — у неё их тоже нет;
// строки нет в ответе — остаётся своя. Ничего не изменилось — тот же объект.
const sameStage = (a: MarkingRow, b: MarkingRow) =>
  (a.stage ?? '') === (b.stage ?? '') && (a.stageNote ?? '') === (b.stageNote ?? '') && (a.marks ?? 0) === (b.marks ?? 0) &&
  Boolean(a.locked) === Boolean(b.locked) && sameEdit(a, b)
export const sameEdit = (a: MarkingRow, b: MarkingRow) => (a.edit ?? '') === (b.edit ?? '') && (a.editNote ?? '') === (b.editNote ?? '') && Boolean(a.added) === Boolean(b.added)
export function mergeStages<T extends MarkingResult>(result: T, rows: MarkingRow[]): T {
  const saved = new Map(rows.map((row) => [row.sourceRow, row]))
  let changed = false
  const next = result.rows.map((row) => {
    const from = saved.get(row.sourceRow)
    if (!from || sameStage(row, from)) return row
    changed = true
    const { stage: _stage, stageNote: _note, marks: _marks, locked: _locked, edit: _edit, editNote: _editNote, added: _added, ...rest } = row
    return { ...rest, ...(from.stage && { stage: from.stage }), ...(from.stageNote && { stageNote: from.stageNote }), ...(from.marks && { marks: from.marks }), ...(from.locked && { locked: true }),
      ...(from.edit && { edit: from.edit }), ...(from.editNote && { editNote: from.editNote }), ...(from.added && { added: true }) }
  })
  return changed ? { ...result, rows: next } : result
}

// Зелёный — правка человека или расчёт; исправления словарём (by пустой) — без фона.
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

export type RowFilter = 'all' | 'ask' | 'fixed' | 'ai' | 'replaced' | 'remark' | 'rejected'
// Строка подходит под фильтр: all — любая; remark — по строке есть замечание проверки (remarkRows);
// fixed — есть правка человека (зелёная ячейка, isGreenFix), исправления словарём не в счёт;
// replaced — ИИ по фото заменил значение из файла (непустой was); rejected — сотрудник отклонил строку (stage);
// иначе есть хотя бы одна ячейка с таким статусом.
export function rowMatches(row: MarkingRow, filter: RowFilter, remarkRows?: ReadonlySet<number>): boolean {
  if (filter === 'remark') return remarkRows?.has(row.sourceRow) ?? false
  if (filter === 'rejected') return row.stage === 'rejected'
  if (filter === 'fixed') return Object.values(row.cells).some(isGreenFix)
  if (filter === 'replaced') return Object.values(row.cells).some((cell) => !!cell.was)
  return filter === 'all' || Object.values(row.cells).some((cell) => cell.status === filter)
}

// Столбец «Статус»: label — текст плашки, tone — тон .badge ('' — нейтральный), tip — подсказка (причина отказа).
export type RowStage = { label: string; tone: '' | 'ok' | 'warn' | 'error' | 'info'; tip?: string }
// Отказ логистики по строке, который ещё не закрыт повторной отправкой: передача, причина, отклонила ли система. missing —
// строка принята, но приехала не вся: текст, чего нет и почему (missingText).
export type RowReject = { shipmentId: number; note: string; bySystem: boolean; missing?: string }
// Статус строки: отметка сотрудника (stage) важнее всего; без неё у отправленного заказа — «На модерации»; до отправки —
// по строке: есть вопрос — «Ждёт ответа», замечание проверки (remarkRows) — «Замечание», иначе «Заполнена». Полученная
// строка — по самому дальнему шагу, до которого дошли её коды (path): у клиента, передано клиенту (ждёт его
// приёмки), введено в оборот, у импортёра, принято логистикой, отправлено логистике; часть кодов — с N/всего (info), все —
// без чисел (ok); кодов в пути нет —
// «Коды нанесены», если владелец отметил нанесение (applied), иначе «Получена». Открытый отказ логистики (reject) у
// полученной строки важнее всех этих шагов; приехало не всё (reject.missing) — «Приехало не всё N/всего», пока принятые коды у
// логистики, дальше — обычный шаг; чего нет — в подсказке. Коды ждут приёмки клиентом — «Передано клиенту», целиком
// «Передано клиенту, ждёт приёмки» — в подсказке: в плашке это три-четыре строки, а строки таблицы — одной высоты.
// Переданы не клиенту заказа (path.recipient) — вместо «У клиента» и «Передано клиенту» — «Передано: имя получателя».
// Правка после кодов (row.edit) важнее всего: «Просит правку», «На правке» (asker — смотрит владелец заказа: это его ход); отказ
// в правке — обычный статус, причина в подсказке. Отклонённая строка и с просьбой, и на правке остаётся отклонённой — причина в подсказке.
// ponytail: строка, поделённая между клиентом заказа и другим получателем, подписана именем другого; понадобится — делить по числам с сервера
export function rowStage(row: MarkingRow, sent: boolean, remarkRows?: ReadonlySet<number>, path?: CodePath, reject?: RowReject, asker = false): RowStage {
  const why = row.stage === 'rejected' && row.stageNote ? `Причина отклонения: ${row.stageNote}` : undefined
  if (row.edit === 'asked') return { label: 'Просит правку', tone: 'warn', tip: asker ? ['Ждёт ответа импортёра', why].filter(Boolean).join('. ') : why }
  if (row.edit === 'open') return { label: 'На правке', tone: asker ? 'warn' : 'info', tip: why }
  if (row.edit === 'refused') {
    const stage = rowStage({ ...row, edit: undefined }, sent, remarkRows, path, reject)
    return { ...stage, tip: [stage.tip, `В правке отказано${row.editNote ? `: ${row.editNote}` : ''}`].filter(Boolean).join('. ') }
  }
  if (row.stage === 'received') {
    if (reject?.bySystem) return { label: 'Отклонено системой', tone: 'error', tip: reject.note || undefined }
    if (reject && !reject.missing) return { label: 'Отклонено логистикой', tone: 'error', tip: reject.note ? `Причина: ${reject.note}` : undefined }
    const marks = row.marks ?? 0
    const other = path?.recipient && `Передано: ${path.recipient}`
    const given = other || 'Передано клиенту'
    const steps: [label: string, done: number, note?: string][] = path
      ? [[other || 'У клиента', path.handed], [given, path.clientWaiting ?? 0, `${given}, ждёт приёмки`], ['Введено в оборот', path.circulated], ['У импортёра', path.importer], ['Принято логистикой', path.accepted], ['Отправлено логистике', path.shipped]]
      : []
    const step = steps.find(([, done]) => done > 0)
    if (reject?.missing && (!path || path.importer === 0)) return { label: `Приехало не всё ${path?.accepted ?? 0}/${marks}`, tone: 'warn', tip: reject.missing }
    if (!step) return { label: row.applied ? 'Коды нанесены' : 'Получена', tone: 'ok' }
    const [label, done, note] = step
    return done < marks ? { label: `${label} ${done}/${marks}`, tone: 'info', tip: [note, reject?.missing].filter(Boolean).join('. ') || undefined } : { label, tone: 'ok', tip: note }
  }
  if (row.stage === 'processing') return { label: 'На обработке', tone: 'info' }
  if (row.stage === 'rejected') return { label: 'Отклонена', tone: 'error', tip: row.stageNote ? `Причина: ${row.stageNote}` : undefined }
  if (sent) return { label: 'На модерации', tone: '' }
  if (rowMatches(row, 'ask')) return { label: 'Ждёт ответа', tone: 'warn' }
  if (rowMatches(row, 'remark', remarkRows)) return { label: 'Замечание', tone: 'warn' }
  return { label: 'Заполнена', tone: '' }
}

// Плашка клиента над отправленным заказом, который импортер взял в работу: отметок сотрудника нет — «на модерации»;
// маркировки у всех строк — «получены» (ok); иначе — сколько строк получили, и отклонённые с причиной в «Статусе» (warn).
export function clientStageNote(rows: MarkingRow[]): { tone: 'ok' | 'warn' | 'info'; text: string } {
  const received = rows.filter((row) => row.stage === 'received').length
  const rejected = rows.filter((row) => row.stage === 'rejected').length
  if (received === 0 && rejected === 0) return { tone: 'info', text: 'Заказ на модерации у импортёра: изменения недоступны' }
  if (received === rows.length) return { tone: 'ok', text: 'Маркировки получены: коды — в столбце «Коды»' }
  const text = `Заказ у импортёра: маркировки получены по ${received} из ${rows.length} строк`
  return rejected > 0 ? { tone: 'warn', text: `${text} · отклонено: ${rejected} — причина в столбце «Статус»` } : { tone: 'info', text }
}

// Таблица для вставки по Ctrl+V в новый интерфейс m-ark.asia — как диапазон из Excel: заголовки первой строкой (сайт
// сопоставляет столбцы по тексту заголовка, порядок не важен), ячейки через табуляцию, строки через \r\n (и в конце).
// Первым — «Клиент» заказа (сайт ищет его в своём справочнике по коду, названию или БИН; клиента нет — нет и столбца).
// Все столбцы, включая правило; после «Производителя» — его налоговый номер и адрес (producers). Сайт разбирает
// документ как «номер + даты» — вид документа убираем; ТН ВЭД по размерам — «36-37: код», сдвоенный размер (40/41)
// не поймёт — диапазон через дефис. Табуляция и перевод строки сломали бы сетку — пробел; значение с кавычки в начале
// сайт читает как ячейку в кавычках (как Excel) — оборачиваем и удваиваем кавычки.
const clip = (text: string) => {
  const flat = text.replace(/\r\n|[\t\r\n]/g, ' ')
  return flat.startsWith('"') ? `"${flat.replace(/"/g, '""')}"` : flat
}
const tnvedPart = (part: string) => {
  const colon = part.indexOf(':')
  const sizes = colon < 0 ? null : part.slice(0, colon).match(/\d+(?:[.,]\d+)?/g)
  if (!sizes) return part
  return `${sizes.length > 1 ? `${sizes[0]}-${sizes[sizes.length - 1]}` : sizes[0]}: ${part.slice(colon + 1).trim()}`
}
const siteValue = (key: string, value: string) =>
  key === 'document' ? value.replace(/^(?:Декларация|Сертификат)(?:\s+|$)/i, '')
    : key === 'tnved' ? value.split(';').map((part) => part.trim()).filter(Boolean).map(tnvedPart).join('; ')
      : value
export function toClipboardText(result: Pick<MarkingFile, 'fields' | 'rows' | 'producers'> & { clientName?: string }): string {
  const producer = (row: MarkingRow) => result.producers?.find((item) => item.name === (row.cells.producer?.value ?? '').trim())
  const client = result.clientName ? [{ title: 'Клиент', value: (_: MarkingRow) => result.clientName ?? '' }] : []
  const columns = [...client, ...result.fields.flatMap((field) => {
    const column = { title: field.title, value: (row: MarkingRow) => {
      const value = row.cells[field.key]?.value ?? ''
      // Заказы, загруженные раньше, хранят ряд одной коробки — сайту нужен на все.
      return field.key === 'sizes' ? fullSizes(row, value) : siteValue(field.key, value)
    } }
    return field.key !== 'producer' ? [column] : [column,
      { title: 'Налоговый номер производителя', value: (row: MarkingRow) => producer(row)?.taxId ?? '' },
      { title: 'Юридический адрес производителя', value: (row: MarkingRow) => producer(row)?.address ?? '' }]
  })]
  const lines = [columns.map((column) => clip(column.title)), ...result.rows.map((row) => columns.map((column) => clip(column.value(row))))]
  return lines.map((line) => `${line.join('\t')}\r\n`).join('')
}

export type AskGroup = { key: string; field: string; text: string; note: string; value: string; indexes: number[] }
// Вопросы, на которые отвечают разом: вопрос количеств (reason boxes/sizes) и ячейка добавленной вручную строки (added: текста
// из файла у неё нет, общего с другими — тоже) — каждый сам по себе; поле правила — по
// пояснению; пустой текст в файле — один на поле; иначе тот же текст (sourceKey) и то же значение.
// text, note, value — первой ячейки; indexes — индексы в result.rows по возрастанию. Порядок — по result.fields,
// в поле — сначала большие группы, при равенстве — по первому появлению.
export function askGroups(result: MarkingResult): AskGroup[] {
  return result.fields.flatMap((field) => {
    const groups = new Map<string, AskGroup>()
    result.rows.forEach((row, index) => {
      const cell = row.cells[field.key]
      if (cell?.status !== 'ask') return
      const text = sourceKey(cell.source)
      const key = row.added || cell.reason === 'boxes' || cell.reason === 'sizes' ? `${field.key}\u0000#${index}`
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
// в несколько строк не ставим — всё пропущено. Подходят строки с ячейкой поля; остальные — skipped. Ничего не подошло — тот
// же объект. Поля правила заполняет fillRule (ruleFill.ts).
export function fillRows<T extends MarkingResult>(result: T, field: string, indexes: number[], value: string): { result: T; filled: number; skipped: number } {
  const unique = [...new Set(indexes)]
  const text = value.trim()
  if (text === '' && unique.length > 1) return { result, filled: 0, skipped: unique.length }
  const rows = unique.map((i) => result.rows[i]).filter((row) => row?.cells[field] !== undefined)
  return {
    result: rows.length > 0 ? applyToRows(result, field, rows.map((row) => row.sourceRow), text) : result,
    filled: rows.length,
    skipped: unique.length - rows.length,
  }
}

// Копирование и вставка ячеек (Ctrl+C, Ctrl+V в таблице). Значения из буфера обмена: по строке на ячейку, из Excel —
// первый столбец; пробелы по краям и пустые строки в конце (Excel дописывает перевод строки) не в счёт.
// ponytail: перевод строки внутри ячейки Excel («в кавычках») читается как две ячейки — в значениях маркировок его не бывает.
export function clipboardValues(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/).map((line) => line.split('\t')[0].trim())
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// Куда встанут значения (индекс строки → значение): одно — во все выделенные ячейки столбца (indexes); несколько — вниз
// от первой видимой выделенной по видимым строкам столбца (visible), по одному в строку; пустое значение строку
// пропускает (вставка не стирает). extra — сколько значений не поместилось до конца таблицы.
export function pasteTargets(values: string[], indexes: number[], visible: number[]): { cells: Map<number, string>; extra: number } {
  if (values.length === 1) return { cells: new Map(indexes.map((index) => [index, values[0]])), extra: 0 }
  const start = visible.findIndex((index) => indexes.includes(index))
  const rows = start < 0 ? [] : visible.slice(start, start + values.length)
  return { cells: new Map(rows.flatMap((index, i): [number, string][] => values[i] ? [[index, values[i]]] : [])), extra: values.length - rows.length }
}

// Значение списка поля — как оно записано в списке сайта (без учёта регистра, ё и лишних пробелов); такого нет — undefined.
export const optionOf = (field: Pick<MarkingField, 'options'>, value: string) => field.options?.find((option) => sourceKey(option) === sourceKey(value))

// Значения cells (индекс строки → значение) в ячейки поля сайта как правка человека (applyEdit: пересчёт количеств тот же).
// Ячейка с тем же значением не трогается, если она не вопрос: вставка того же текста не делает её правкой человека.
// filled — сколько ячеек изменилось; ни одной — тот же объект. edit — правка одной ячейки (страница даёт ruleEdit).
export function pasteCells<T extends MarkingResult>(result: T, field: string, cells: ReadonlyMap<number, string>, edit: (row: MarkingRow, field: string, text: string) => MarkingRow = applyEdit): { result: T; filled: number } {
  let filled = 0
  const rows = result.rows.map((row, index) => {
    const text = cells.get(index), cell = row.cells[field]
    if (text === undefined || !cell || (cell.value === text && cell.status !== 'ask')) return row
    filled++
    return edit(row, field, text)
  })
  return filled > 0 ? { result: { ...result, rows }, filled } : { result, filled }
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
// и что сделать второй строкой, count — ячеек (поле) или разных строк (правило), qty — вопрос количеств, combo — пункт правила про
// сочетание верха и вида обуви, которого нет в правиле.
export type PanelItem = { key: string; label: string; note: string; count: number; qty: boolean; combo: boolean; groups: AskGroup[] }
// Карточка вкладки: поле или одна «Нет в правиле» на все поля правила (fields — затронутые, по result.fields);
// rows — разных строк с вопросами карточки.
export type PanelCard = { kind: 'field'; key: string; title: string; rows: number; items: PanelItem[] }
  | { kind: 'rule'; key: string; fields: string[]; title: string; rows: number; items: PanelItem[] }

// Что сделать с полем: глагол и объект в винительном падеже (по названиям столбцов). Из них — задание карточки вкладки
// «Вопросы» («Выберите материал верха») и пункт вкладки «Строка» («Выбрать материал верха»).
const VERBS = { pick: ['Выберите', 'Выбрать'], enter: ['Укажите', 'Указать'], check: ['Проверьте', 'Проверить'] } as const
const TASKS: Record<string, [keyof typeof VERBS, string]> = {
  brand: ['pick', 'торговую марку'], article: ['enter', 'артикул'], name: ['pick', 'наименование'], color: ['pick', 'цвет'],
  kind: ['pick', 'вид обуви'], child: ['enter', ', детская ли обувь'], gender: ['pick', 'пол'], usage: ['pick', 'назначение обуви'],
  upper: ['pick', 'материал верха'], lining: ['pick', 'материал подкладки'], sole: ['pick', 'материал подошвы'], heel: ['enter', 'высоту каблука'],
  sizes: ['check', 'размерный ряд'], boxes: ['check', 'количество коробок'], pairsPerBox: ['check', 'количество пар в коробке'], totalPairs: ['check', 'итого пар'],
}
// Задание по полю: do — «Выберите материал верха», todo — «Выбрать материал верха»; поля нет в словаре — «Заполните: {title}».
export function fieldTask(field: Pick<MarkingField, 'key' | 'title'>, form: 'do' | 'todo'): string {
  const task = TASKS[field.key]
  const at = form === 'do' ? 0 : 1
  return task ? `${VERBS[task[0]][at]}${task[1].startsWith(',') ? '' : ' '}${task[1]}` : `${['Заполните', 'Заполнить'][at]}: ${field.title}`
}

export const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
// Вторая строка пункта поля: причина (note) с заглавной, без начального «в файле » (оно уже в первой строке), и через
// тире — что сделать (action); причины нет — только действие. В причине уже сказано, что делать («выберите лист с
// нужным клиентом», «— проверьте», «заведите её на сайте»), — без действия: второе указание увело бы от верного. В
// причине уже есть тире (ответы моделей «deepseek — Кожа, gemini — Замша») — действие отдельным предложением.
const TOLD = /выберите|укажите|впишите|проверьте|исправьте|заведите|заполните/i
export function askNote(note: string, action: string): string {
  const reason = upperFirst(note.trim().replace(/^в файле\s+/i, ''))
  if (!reason) return upperFirst(action)
  if (TOLD.test(reason)) return reason
  return reason.includes(' — ') ? `${reason}. ${upperFirst(action)}` : `${reason} — ${action}`
}

// Пояснения сервера к полям правила (marking/rules.go): сочетание верха и вида — метка «X + Y» без второй строки (что
// делать — в подсказке карточки); иначе метка — текст до первого «: » или «; » (что раньше), note — после него
// («впишите вместо «?»» и т. п.); разделителя нет — весь текст в метке. Пустое пояснение — «нет значения по правилу».
// Действия («укажите», «впишите» …) в тексте нет — к note добавляется «впишите вручную».
const RULE_COMBO = /^В правиле нет сочетания «(.+)» \+ «(.+)»: укажите вручную$/
function ruleText(note: string): Pick<PanelItem, 'label' | 'note' | 'combo'> {
  const combo = RULE_COMBO.exec(note)
  if (combo) return { label: `${combo[1]} + ${combo[2]}`, note: '', combo: true }
  const at = /: |; /.exec(note)
  const [label, rest] = note === '' ? ['нет значения по правилу', ''] : at ? [note.slice(0, at.index), note.slice(at.index + 2)] : [note, '']
  const act = TOLD.test(note) ? rest : rest ? `${rest} — впишите вручную` : 'впишите вручную'
  return { label, note: act, combo: false }
}

// Карточки вкладки «Вопросы» из групп askGroups (groups — по этой таблице). Обычное поле — своя карточка с заданием
// (fieldTask), пункт — группа («В N строках в файле «текст»» или «… пусто», у вопроса количеств — «Строка N»; вторая строка —
// askNote); поля правила — одна карточка, пункт — одно пояснение
// во всех полях правила (одни и те же сочетания не повторяются в каждом столбце), у добавленной вручную строки — свой («Строка N,
// добавлена вручную»). Карточки полей — по убыванию строк,
// «Нет в правиле» — последней (сначала то, без чего не отправить на модерацию); пункты — по убыванию count; при равенстве у
// поля — порядок групп (как askGroups), у правила — по наименьшей строке среди всех его групп (не зависит от того,
// какое поле правила сейчас первое с вопросами).
export function panelItems(result: MarkingResult, groups: AskGroup[]): PanelCard[] {
  const cards: PanelCard[] = []
  let rule: Extract<PanelCard, { kind: 'rule' }> | null = null
  const byNote = new Map<string, PanelItem>()
  // Ячейка добавленной вручную строки — какая это строка («в файле» про неё не скажешь); иначе ''.
  const manual = (group: AskGroup) => result.rows[group.indexes[0]]?.added ? `Строка ${group.indexes[0] + 1}, добавлена вручную` : ''
  for (const field of result.fields) {
    const own = groups.filter((group) => group.field === field.key)
    if (own.length === 0) continue
    if (field.rule) {
      if (!rule) cards.push(rule = { kind: 'rule', key: 'rule', fields: [], title: 'Впишите значения по правилу', rows: 0, items: [] })
      rule.fields.push(field.key)
      for (const group of own) {
        const note = group.note.trim(), own = manual(group), id = own ? `${note}\u0000#${group.indexes[0]}` : note
        let item = byNote.get(id)
        if (!item) {
          const text = ruleText(note)
          byNote.set(id, item = { key: `rule\u0000${id}`, ...text, note: [own, text.note].filter(Boolean).join(' — '), count: 0, qty: false, groups: [] })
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
      const n = group.indexes.length
      const where = `В ${n} ${plural(n, 'строке', 'строках', 'строках')} в файле`
      const options = Boolean(field.options?.length) || group.indexes.some((index) => Boolean(result.rows[index]?.cells[field.key]?.options?.length))
      return {
        key: group.key, label: manual(group) || (qty ? `Строка ${group.indexes[0] + 1}` : text ? `${where} «${text}»` : `${where} пусто`),
        note: qty ? askNote(group.note.trim() || 'количества не сходятся', 'исправьте числа') : askNote(group.note, options ? 'выберите вариант' : 'впишите значение'),
        count: n, qty, combo: false, groups: [group],
      }
    })
    cards.push({ kind: 'field', key: field.key, title: fieldTask(field, 'do'), rows: items.reduce((sum, item) => sum + item.count, 0), items })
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

export type RowTodo = { field: string; text: string; kind: 'ask' | 'rule' | 'remark' }
// Что осталось сделать в строке index (вкладка «Строка»): вопросы по порядку полей — задание fieldTask (у поля правила —
// «Вписать по правилу: {short}»), за ними неразобранные замечания проверки этой строки по порядку remarks.
export function rowTodos(result: MarkingResult, index: number, remarks: MarkingRemark[], short: (field: MarkingField) => string = (field) => field.title): RowTodo[] {
  const row = result.rows[index]
  if (!row) return []
  const asks = result.fields.flatMap((field): RowTodo[] => row.cells[field.key]?.status !== 'ask' ? []
    : [field.rule ? { field: field.key, text: `Вписать по правилу: ${short(field)}`, kind: 'rule' } : { field: field.key, text: fieldTask(field, 'todo'), kind: 'ask' }])
  const own = remarks.filter((remark) => remark.rows.includes(row.sourceRow)).map((remark): RowTodo => ({
    field: remark.field, kind: 'remark',
    text: `Разобрать замечание: ${result.fields.find((field) => field.key === remark.field)?.title ?? remark.field} — «${remark.text}»`,
  }))
  return [...asks, ...own]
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

// Группа строк заказа по накладной: shipment — передача логистике (null — «Ещё не отправлено», id 0, и «Без кодов», id NO_CODES); indexes — строки по
// порядку на экране (индексы в file.rows); codes — кодов в накладной (у неотправленных — ещё не отправлено); accepted —
// сколько строк приняла логистика; rejected — строк, которые логистика вернула (открытый отказ; отказ системы не в счёт).
export const NO_CODES = -1
export type WaybillGroup = { id: number; shipment: Shipment | null; indexes: number[]; codes: number; accepted: number; rejected: number }
// Приехало не всё — строка остаётся в своей накладной, codes — без неприехавших.
// Накладная строки — самая новая передача, где строку не отклонили; такой нет или у строки открытый отказ — «Ещё не отправлено». Накладные — по
// возрастанию номера, за ними «Ещё не отправлено» (сначала строки с открытым отказом, rejects), последней — «Без кодов»: кодов у
// строки нет (отклонил модератор, ещё не выданы), отправлять нечего. Остальное — как в файле.
export function waybillGroups(file: Pick<MarkingFile, 'rows' | 'codePath'>, shipments: Shipment[], rejects: ReadonlyMap<number, RowReject> | null): WaybillGroup[] {
  // От старых передач к новым: последняя запись о строке — её накладная.
  const byRow = new Map<number, { shipment: Shipment; count: number; accepted: boolean }>()
  for (const shipment of [...shipments].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id)) for (const item of shipment.items) {
    const { status } = itemState(item, shipment)
    if (status === 'rejected') continue
    const prev = byRow.get(item.sourceRow), same = prev?.shipment === shipment ? prev : undefined
    byRow.set(item.sourceRow, { shipment, count: (same?.count ?? 0) + item.count - (item.missing ?? 0), accepted: (same?.accepted ?? true) && status === 'accepted' })
  }
  const groups = new Map<number, WaybillGroup>()
  const returned: number[] = []
  file.rows.forEach((row, index) => {
    const refusal = rejects?.get(row.sourceRow), reject = refusal?.missing ? undefined : refusal, sent = reject ? undefined : byRow.get(row.sourceRow), id = sent?.shipment.id ?? (row.marks ? 0 : NO_CODES)
    let group = groups.get(id)
    if (!group) groups.set(id, group = { id, shipment: sent?.shipment ?? null, indexes: [], codes: 0, accepted: 0, rejected: 0 })
    if (reject) returned.push(index)
    else group.indexes.push(index)
    group.codes += sent ? sent.count : Math.max(0, (row.marks ?? 0) - (file.codePath[row.sourceRow]?.shipped ?? 0))
    if (sent?.accepted) group.accepted++
    if (reject && !reject.bySystem) group.rejected++
  })
  groups.get(0)?.indexes.unshift(...returned)
  // Без накладной (id 0 и NO_CODES) — в конце, «Без кодов» после «Ещё не отправлено».
  return [...groups.values()].sort((a, b) => Number(!a.shipment) - Number(!b.shipment) || (a.shipment ? a.id - b.id : b.id - a.id))
}
