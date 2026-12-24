import { MarkingResult, MarkingRow, MarkingRuleValues } from './markingApi'
import { applyEdit, readSizes } from './markingGroups'

// Ручное заполнение столбцов правила (документ, производитель, КП ВЭД, ТН ВЭД, GPC) из окошка ячейки: готовые значения
// берутся из правила (MarkingFile.rule), ТН ВЭД пишут строками «размер — код» (SizeLine).

const value = (row: MarkingRow, key: string) => (row.cells[key]?.value ?? '').trim()

// Строка окошка ТН ВЭД: size — «38» или диапазон «36–37» (сдвоенный размер — «40/41»), code — 10 цифр.
export type SizeLine = { size: string; code: string }

const SIZE = String.raw`(\d+(?:[.,]\d+)?)(?:/(\d+(?:[.,]\d+)?))?`
const RANGE = new RegExp(`^${SIZE}(?:–${SIZE})?$`)
// Лишние пробелы и вид тире — как пишет сервер: «36 - 37» → «36–37».
const cleanLine = ({ size, code }: SizeLine): SizeLine => ({ size: size.trim().replace(/\s*[-–—]\s*/g, '–'), code: code.replace(/\s/g, '') })
// Границы размера; не размер — null.
function bounds(size: string): { lo: number; hi: number } | null {
  const all = size.match(RANGE)?.slice(1).filter(Boolean).map((text) => Number(text.replace(',', '.')))
  return all ? { lo: Math.min(...all), hi: Math.max(...all) } : null
}
export const badSize = (line: SizeLine) => !bounds(cleanLine(line).size)
export const badCode = (line: SizeLine) => !/^\d{10}$/.test(cleanLine(line).code)
// Полностью пустая строка окошка — не ответ: при сохранении пропускается.
export const filledLines = (lines: SizeLine[]) => lines.map(cleanLine).filter(({ size, code }) => size || code)

// Размеры строки по порядку; ряд пустой или не читается — пусто.
const sizesOf = (row: MarkingRow) => (readSizes(value(row, 'sizes'), [value(row, 'pairsPerBox'), value(row, 'totalPairs')])?.sizes ?? [])
  .map(({ label, lo, hi }) => ({ label: label.replace('-', '/'), lo, hi }))

// Подряд идущие размеры с одним by — одним диапазоном «36–38».
function ranges(sizes: { label: string; by: string }[]): { label: string; by: string }[] {
  const out: { first: string; last: string; by: string }[] = []
  for (const { label, by } of sizes) {
    const last = out.at(-1)
    if (last?.by === by) last.last = label
    else out.push({ first: label, last: label, by })
  }
  return out.map(({ first, last, by }) => ({ label: first === last ? first : `${first}–${last}`, by }))
}

// Строки с пустым кодом для этих размеров; до 37 и от 38 — разные коды (граница правила), поэтому отдельно.
const blankLines = (sizes: { label: string; lo: number; hi: number }[]): SizeLine[] =>
  ranges(sizes.map(({ label, lo, hi }) => ({ label, by: hi <= 37 ? 'small' : lo < 38 ? 'between' : 'big' }))).map(({ label }) => ({ size: label, code: '' }))

// Что показать при открытии: запись ячейки по частям («?» — пустой код), пустая — размеры строки без кодов.
export function openLines(row: MarkingRow): SizeLine[] {
  const parts = value(row, 'tnved').split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const at = part.lastIndexOf(':'), code = part.slice(at + 1).trim()
    return { size: part.slice(0, Math.max(at, 0)).trim(), code: code === '?' ? '' : code }
  })
  const lines = parts.length > 0 ? parts : blankLines(sizesOf(row))
  return lines.length > 0 ? lines : [{ size: '', code: '' }]
}

export const linesText = (lines: SizeLine[]) => filledLines(lines).map(({ size, code }) => `${size}: ${code}`).join('; ')

const covering = (lines: SizeLine[], { lo, hi }: { lo: number; hi: number }) => lines.find((line) => {
  const range = bounds(cleanLine(line).size)
  return range !== null && range.lo <= lo && hi <= range.hi
})

// Запись для другой строки: каждому её размеру — код строки окошка, куда он входит; хоть один не входит — ''.
export function textFor(row: MarkingRow, lines: SizeLine[]): string {
  const sizes = sizesOf(row).map((size) => ({ label: size.label, by: covering(lines, size)?.code.replace(/\s/g, '') ?? '' }))
  return sizes.some(({ by }) => !by) ? '' : ranges(sizes).map(({ label, by }) => `${label}: ${by}`).join('; ')
}

// Размеры строк rows, которых нет ни в одной строке окошка, — новыми строками с пустым кодом.
export function missingLines(rows: MarkingRow[], lines: SizeLine[]): SizeLine[] {
  const left = new Map(rows.flatMap(sizesOf).filter((size) => !covering(lines, size)).map((size) => [size.label, size]))
  return blankLines([...left.values()].sort((a, b) => a.lo - b.lo || a.hi - b.hi))
}

// Готовое значение окошка: щелчок ставит его как есть; detail — для какой обуви.
export type RuleChoice = { value: string; detail?: string }

// Готовые значения поля key из правила: КП ВЭД и GPC — его коды, документ и производитель — взрослой и детской обуви
// (своё строке row — первым). У ТН ВЭД их нет: там строки «размер — код».
export function ruleChoices(rule: MarkingRuleValues | undefined, key: string, row: MarkingRow): RuleChoice[] {
  if (!rule) return []
  if (key === 'kpved' || key === 'gpc') return [...new Set(rule.groups.map((group) => group[key]).filter(Boolean))].sort().map((code) => ({ value: code }))
  if (key !== 'document' && key !== 'producer') return []
  const adult = rule.adult[key], child = rule.child[key]
  if (adult === child) return adult ? [{ value: adult }] : []
  const list = [{ value: adult, detail: 'Для взрослой обуви' }, { value: child, detail: 'Для детской обуви' }].filter((choice) => choice.value)
  return value(row, 'child') === 'Да' ? list.reverse() : list
}

// Строки, которым подходит тот же ответ: документ и производитель — такая же детская или взрослая обувь, коды — тот же
// материал верха и вид, у ТН ВЭД ещё и пол (от него зависит код). Своих значений у строки нет — null.
export function sameByRule(result: MarkingResult, at: { index: number; key: string }): { label: string; indexes: number[] } | null {
  const row = result.rows[at.index]
  const profile = at.key === 'document' || at.key === 'producer'
  const own = (of: MarkingRow) => profile ? [value(of, 'child')] : [value(of, 'upper'), value(of, 'kind'), ...at.key === 'tnved' ? [value(of, 'gender')] : []]
  const mine = row ? own(row) : ['']
  if (mine.includes('')) return null
  return {
    label: at.key === 'tnved' ? 'Тот же материал, вид и пол' : !profile ? 'Тот же материал и вид' : mine[0] === 'Да' ? 'Детская обувь' : 'Взрослая обувь',
    indexes: result.rows.flatMap((of, index) => of.cells[at.key] && own(of).every((text, i) => text === mine[i]) ? [index] : []),
  }
}

type RuleTable = MarkingResult & { rulesApplied?: boolean }
// Можно ли поставить значение в ячейку поля правила: открытая (at) — всегда; остальные — вопрос или, пока «Заполнить по
// правилу» не нажимали, пустая. После правила пустая ячейка ждёт данных строки: правка закрыла бы её от пересчёта.
export function ruleFillable(result: RuleTable, index: number, key: string, at: { index: number; key: string }): boolean {
  const cell = result.rows[index]?.cells[key]
  return cell !== undefined && ((index === at.index && key === at.key) || cell.status === 'ask' || (!cell.value && result.rulesApplied === false))
}

// Поставить строкам indexes поле at.key; at — открытая ячейка; valueFor — значение для строки: пустое и ТН ВЭД без
// какого-то кода («?») не ставятся. filled — сколько ячеек изменилось; ни одной — тот же объект.
export function fillRule<T extends RuleTable>(result: T, indexes: number[], at: { index: number; key: string }, valueFor: (row: MarkingRow) => string): { result: T; filled: number } {
  const wanted = new Set(indexes)
  let filled = 0
  const rows = result.rows.map((row, index) => {
    if (!wanted.has(index) || !ruleFillable(result, index, at.key, at)) return row
    const text = valueFor(row).trim(), cell = row.cells[at.key]
    if (!text || (at.key === 'tnved' && text.includes('?')) || (cell.value === text && cell.status !== 'ask')) return row
    filled++
    return applyEdit(row, at.key, text)
  })
  return filled > 0 ? { result: { ...result, rows }, filled } : { result, filled }
}
