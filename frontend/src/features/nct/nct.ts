import { plural } from '@/shared/lib/plural'
import type { NctBatchSummary, NctFields, NctRow, NctStatus, OktruCandidate } from './nctApi'

export const statusLabels: Record<NctStatus, string> = {
  draft: 'Не отправлена', creating: 'Создаётся', new: 'Новая', onModeration: 'На модерации', accepted: 'Принято в работу',
  underRevision: 'На доработке', rejected: 'Отклонено', cancelled: 'Отозвано', readyToPublish: 'Готов к публикации',
  existingProductSelected: 'Выбран существующий', completed: 'Выполнено',
}

// Тон статуса заявки (ok, warn, error, info; '' — нейтральный): в таблицах и списках — точка (.status-dot),
// в шапке партии или карточки — бейдж (.badge).
export const statusTone: Record<NctStatus, string> = {
  draft: '', creating: 'info', new: 'info', onModeration: 'info', accepted: 'info', underRevision: 'warn', rejected: 'error',
  cancelled: '', readyToPublish: 'warn', existingProductSelected: 'ok', completed: 'ok',
}

// Статусы, в которых НКТ принимает правку заявки (draft — ещё не отправлялась).
export const editable = (status: NctStatus) => status === 'draft' || status === 'new' || status === 'underRevision' || status === 'cancelled'

// Статусы, которые меняет НКТ: пока они есть, страница партии обновляется сама.
export const waiting = (row: NctRow) => row.oktruState === 'pending' || ['creating', 'onModeration', 'accepted', 'readyToPublish'].includes(row.status)

// Можно отправить: ОКТРУ подтверждён и заявка не на модерации и не завершена. underRevision с похожими
// карточками решается выбором карточки, а не повторной отправкой.
export const sendable = (row: NctRow) => row.oktruConfirmed && row.fields.oktru !== '' && editable(row.status) && row.duplicates.length === 0

// Подписи полей заявки (по кодам атрибутов НКТ — для замечаний модератора).
export const fieldLabels: Record<keyof NctFields, string> = {
  oktru: 'ОКТРУ', name_ru: 'Полное наименование (рус)', name_kk: 'Полное наименование (қаз)', short_name_ru: 'Краткое наименование (рус)',
  country: 'Страна происхождения', measure_unit: 'Единица измерения', quantity: 'Количественное значение', tnved: 'ТН ВЭД',
  a4282e5d: 'Наименование производителя', gtin: 'GTIN',
}

// Ждёт действия сотрудника: замечания, похожие карточки, отказ без NTIN, ошибка отправки.
export const needsAction = (row: NctRow) => !row.ntin && (['underRevision', 'rejected', 'cancelled'].includes(row.status) || row.error !== '')

// Вкладки партии — шаги работы: проверить ОКТРУ → отправить → ждать НКТ → NTIN; отдельно — что требует действия.
export type RowFilter = 'all' | 'check' | 'ready' | 'nkt' | 'action' | 'done'
export const rowFilters: { value: RowFilter; label: string; test: (row: NctRow) => boolean }[] = [
  { value: 'all', label: 'Все', test: () => true },
  { value: 'check', label: 'Проверить ОКТРУ', test: (row) => row.status === 'draft' && !row.oktruConfirmed },
  { value: 'ready', label: 'Готовы к отправке', test: (row) => sendable(row) && row.requestId === null && !needsAction(row) },
  { value: 'nkt', label: 'В НКТ', test: (row) => !row.ntin && !needsAction(row) && row.requestId !== null || row.status === 'creating' && !row.error },
  { value: 'action', label: 'Нужно действие', test: needsAction },
  { value: 'done', label: 'С NTIN', test: (row) => row.ntin !== '' },
]

// Поиск по строкам партии: номер строки, наименование (для НКТ и из инвойса), ТН ВЭД, NTIN.
export function matchesQuery(row: NctRow, query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return String(row.sourceRow) === q || [row.fields.name_ru, row.source.name, row.fields.tnved, row.ntin, row.oktruName].some((value) => value.toLowerCase().includes(q))
}

// Номера строк с одинаковым name_ru внутри партии: предупреждение (НКТ проверяет уникальность наименования).
export function duplicateNames(rows: NctRow[]): Map<number, number[]> {
  const byName = new Map<string, number[]>()
  for (const row of rows) {
    const key = row.fields.name_ru.trim().toLowerCase()
    if (key) byName.set(key, [...(byName.get(key) ?? []), row.sourceRow])
  }
  const result = new Map<number, number[]>()
  for (const row of rows) {
    const same = byName.get(row.fields.name_ru.trim().toLowerCase()) ?? []
    if (same.length > 1) result.set(row.id, same.filter((source) => source !== row.sourceRow))
  }
  return result
}

// Строки «Выбран существующий» — заявка взяла NTIN карточки, которая уже была в НКТ: номер строки партии, по которой
// эта карточка создана (первая «Выполнено» с тем же NTIN); 0 — карточка не из этой партии.
export function ntinSources(rows: NctRow[]): Map<number, number> {
  const created = new Map<string, number>()
  for (const row of rows) if (row.status === 'completed' && row.ntin && !created.has(row.ntin)) created.set(row.ntin, row.sourceRow)
  return new Map(rows.filter((row) => row.status === 'existingProductSelected').map((row) => [row.id, created.get(row.ntin) ?? 0]))
}

// Колонки инвойса по заголовкам: наименование, HC code, производитель и GTIN (−1 — не найдена; сотрудник выберет сам).
export function guessColumns(headers: string[]): { name: number; hsCode: number; manufacturer: number; gtin: number } {
  const find = (test: (header: string) => boolean) => headers.findIndex((header) => test(header.toLowerCase()))
  return {
    name: find((h) => h.includes('наименование') || h.includes('品名') || h.includes('description')),
    hsCode: find((h) => /\bhs\b|\bhc\b|тн ?вэд|hs code|hc code|海关编码/.test(h)),
    manufacturer: find((h) => h.includes('производител') || h.includes('manufacturer') || h.includes('生产')),
    gtin: find((h) => /gtin|штрих|bar ?code|条码|条形码/.test(h)),
  }
}

// Строка заголовков таблицы товаров, если над ней шапка инвойса (грузоотправитель, номер, дата): первая строка,
// где нашлись колонки наименования и HC code. null — не нашлась (или заголовки уже в строке 1).
export function findHeaderRow(headers: string[], rows: { sourceRow: number; values: Record<string, string> }[]): number | null {
  for (const row of rows.slice(0, 50)) {
    const guess = guessColumns(headers.map((header) => row.values[header] ?? ''))
    if (guess.name >= 0 && guess.hsCode >= 0) return row.sourceRow
  }
  return null
}

// Замечания модератора по коду атрибута; measure — составной атрибут единицы и количества.
export function remarksByField(row: NctRow): Partial<Record<keyof NctFields, string>> {
  const result: Partial<Record<keyof NctFields, string>> = {}
  for (const item of row.statusDetail.revisionDetails ?? []) {
    const keys = item.attributeCode === 'measure' ? ['measure_unit', 'quantity'] : [item.attributeCode]
    for (const key of keys) if (key in row.fields) result[key as keyof NctFields] = item.comment
  }
  return result
}

// Правка производителя: загрузка инвойса дописывает его в конец наименований, поэтому в наименованиях, где он
// стоит, он меняется вместе с полем (НКТ сверяет их между собой). Наименование без производителя не трогаем.
export function manufacturerPatch(fields: NctFields, value: string): Partial<NctFields> {
  const old = fields.a4282e5d.trim()
  const patch: Partial<NctFields> = { a4282e5d: value }
  if (old) for (const key of ['name_ru', 'name_kk', 'short_name_ru'] as const) {
    // Замена функцией: в названии может быть «$», а в строке замены он служебный.
    if (fields[key].includes(old)) patch[key] = fields[key].replace(old, () => value)
  }
  return patch
}

// Откуда кандидат ОКТРУ и почему: у ИИ — его объяснение, у прошлых выборов — для какого кода, у поиска — просто «по словам».
export function candidateNote(item: OktruCandidate): string {
  if (item.source === 'ai') return item.reason ? `ИИ: ${item.reason}` : 'ИИ'
  if (item.source === 'memory') return item.reason || 'выбирали раньше'
  return 'совпадение по словам наименования'
}

// Уверенность показываем только у ИИ и прошлых выборов: у поиска по словам число условное.
export const candidateScore = (item?: OktruCandidate) => item && item.source !== 'search' ? item.confidence : undefined

// Вопрос перед удалением партии. Отправленную удаляет только администратор: из программы пропадают номера заявок и NTIN.
export const deleteBatchQuestion = (name: string, sent: number, completed: number) => ({
  title: `Удалить партию «${name}»?`, action: 'Удалить', danger: true,
  text: sent > 0
    ? `Отправлено заявок: ${sent}, получено NTIN: ${completed}. В НКТ заявки и карточки останутся, а из программы номера заявок и NTIN пропадут — вернуть партию будет нельзя.`
    : 'Заявки из неё в НКТ не отправлялись.',
})

// Ключ наименования как на сервере (nct.NameKey): русская часть до «/китайский текст», без регистра и лишних пробелов.
function nameKey(name: string): string {
  let russian = name
  for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
    const rest = name.slice(i + 1)
    if (/\p{Script=Han}/u.test(rest) && !/\p{Script=Cyrillic}/u.test(rest)) {
      russian = name.slice(0, i)
      break
    }
  }
  return russian.trim().split(/\s+/).filter(Boolean).join(' ').toLowerCase()
}

const bySourceRow = (rows: NctRow[]) => [...rows].sort((a, b) => a.sourceRow - b.sourceRow)

// Одинаковые товары партии (наименование из инвойса + ТН ВЭД, как сервер при подтверждении ОКТРУ) — одной группой.
// Группы в порядке инвойса, строки внутри — по номеру строки.
export type RowGroup = { key: string; rows: NctRow[] }
export function rowGroups(rows: NctRow[]): RowGroup[] {
  const groups = new Map<string, NctRow[]>()
  for (const row of bySourceRow(rows)) {
    const key = nameKey(row.source.name) + '\x00' + row.fields.tnved
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups].map(([key, items]) => ({ key, rows: items }))
}

// Номера строк подписью: серия подряд — «23–28»; пара подряд среди других номеров — через запятую («20, 21, 31»).
export function rowNumbers(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b)
  const runs: number[][] = []
  for (const n of sorted) {
    const last = runs.at(-1)
    if (last && n === last[last.length - 1] + 1) last.push(n)
    else runs.push([n])
  }
  return runs.flatMap((run) => run.length >= 3 || run.length === 2 && runs.length === 1
    ? [`${run[0]}–${run[run.length - 1]}`] : run.map(String)).join(', ')
}

// «Общее для партии»: страны, единицы (с кодом) и производители с числом строк — сначала самые частые.
export type Counted = { value: string; count: number; code?: string }
export function batchCommon(rows: NctRow[]): { countries: Counted[]; units: Counted[]; manufacturers: Counted[] } {
  const count = (pick: (row: NctRow) => string, code?: (row: NctRow) => string) => {
    const result = new Map<string, Counted>()
    for (const row of rows) {
      const value = pick(row).trim()
      if (!value) continue
      const key = value.toLowerCase() // «Китай» из инвойса и «КИТАЙ» по умолчанию — одна страна
      const item = result.get(key) ?? { value, count: 0, ...(code && { code: code(row) }) }
      item.count++
      result.set(key, item)
    }
    return [...result.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  }
  return {
    countries: count((row) => row.fields.country),
    units: count((row) => row.fields.measure_unit, (row) => row.fields.quantity),
    manufacturers: count((row) => row.fields.a4282e5d),
  }
}

// Строки, ждущие действия, в порядке инвойса.
export const errorRows = (rows: NctRow[]) => bySourceRow(rows).filter(needsAction)

// Следующая (1) или предыдущая (−1) строка с ошибкой относительно текущей, без перехода по кругу.
export function neighborError(rows: NctRow[], currentId: number, dir: 1 | -1): NctRow | null {
  const sorted = bySourceRow(rows)
  const index = sorted.findIndex((row) => row.id === currentId)
  if (index < 0) return null
  for (let i = index + dir; i >= 0 && i < sorted.length; i += dir) if (needsAction(sorted[i])) return sorted[i]
  return null
}

// Чем ошибка строки отличается от других: замечания модератора (код атрибута + текст, без порядка),
// без замечаний — текст ошибки или ответа НКТ. '' — сравнивать не с чем.
function errorKey(row: NctRow): string {
  const details = row.statusDetail.revisionDetails ?? []
  if (details.length > 0) return 'r:' + details.map((item) => JSON.stringify([item.attributeCode, item.comment])).sort().join('\n')
  const text = [row.error, row.statusDetail.comment ?? '', row.statusDetail.reason ?? ''].map((value) => value.trim()).find(Boolean)
  return text ? 't:' + text : ''
}

// Другие строки, ждущие действия, с той же ошибкой — для «Применить к строкам с той же ошибкой». Ошибка про GTIN у
// каждой строки своя (GTIN не повторяется): для неё других строк нет — иначе один GTIN записался бы в несколько строк.
export function sameErrorRows(rows: NctRow[], row: NctRow): NctRow[] {
  const key = errorKey(row)
  if (!key || /gtin/i.test(key)) return []
  return rows.filter((item) => item.id !== row.id && needsAction(item) && errorKey(item) === key)
}

const countOf = (rows: NctRow[], value: RowFilter) => rows.filter(rowFilters.find((item) => item.value === value)!.test).length

// Этап партии: проверка ОКТРУ (ничего не отправлено, есть что проверять или идёт подбор), в работе, готова.
export function batchStage(rows: NctRow[]): 'empty' | 'check' | 'work' | 'done' {
  if (rows.length === 0) return 'empty'
  if (rows.every((row) => row.ntin !== '')) return 'done'
  if (rows.every((row) => row.requestId === null) && (countOf(rows, 'check') > 0 || rows.some((row) => row.oktruState === 'pending'))) return 'check'
  return 'work'
}

// Кнопки шапки партии: главная — первый шаг, ждущий сотрудника; вторичная — независимый следующий шаг;
// next — хвост подписи «Дальше: …» про шаг, не попавший в кнопки.
export type Step = { kind: 'fix' | 'check' | 'send' | 'download'; count: number }
export function headerPlan(rows: NctRow[]): { primary: Step | null; secondary: Step | null; next: string } {
  if (batchStage(rows) === 'done') return { primary: { kind: 'download', count: rows.length }, secondary: null, next: '' }
  const action = countOf(rows, 'action'), check = countOf(rows, 'check'), ready = countOf(rows, 'ready')
  if (action > 0) {
    const secondary: Step | null = ready > 0 ? { kind: 'send', count: ready } : check > 0 ? { kind: 'check', count: check } : null
    const next = check > 0 && secondary?.kind !== 'check' ? `проверить ОКТРУ у ${check} ${plural(check, 'строки', 'строк', 'строк')}` : ''
    return { primary: { kind: 'fix', count: action }, secondary, next }
  }
  if (check > 0) {
    const unsent = rows.filter((row) => !row.ntin && row.requestId === null).length
    return {
      primary: { kind: 'check', count: check }, secondary: ready > 0 ? { kind: 'send', count: ready } : null,
      next: `отправить в НКТ все ${unsent} ${plural(unsent, 'строку', 'строки', 'строк')}`,
    }
  }
  if (ready > 0) return { primary: { kind: 'send', count: ready }, secondary: null, next: '' }
  return { primary: null, secondary: null, next: '' }
}

// Ход работы партии в списке: ОКТРУ подтверждён → отправлено → NTIN; pending — ОКТРУ ещё подбирается.
export const batchProgress = (item: Pick<NctBatchSummary, 'rows' | 'confirmed' | 'sent' | 'completed' | 'pending'>) =>
  ({ rows: item.rows, oktru: item.confirmed, sent: item.sent, ntin: item.completed, pending: item.pending })

// Состояние партии в списке партий: этап работы (что требует действия — в batchAttention).
export function batchState(item: Pick<NctBatchSummary, 'rows' | 'confirmed' | 'sent' | 'completed' | 'pending'>): { tone: string; label: string } {
  if (item.pending > 0) return { tone: '', label: 'Подбор ОКТРУ' }
  if (item.rows > 0 && item.completed === item.rows) return { tone: 'ok', label: 'Готово' }
  if (item.sent - item.completed > 0) return { tone: 'info', label: 'В НКТ' }
  if (item.rows > 0 && item.confirmed === item.rows) return { tone: '', label: 'Ждёт отправки' }
  return { tone: 'warn', label: 'Проверка ОКТРУ' }
}

// Плашки «Внимание» в списке партий; пустой список — всё в порядке.
export function batchAttention(item: Pick<NctBatchSummary, 'rows' | 'confirmed' | 'sent' | 'attention' | 'pending'>): { tone: 'error' | 'warn' | ''; label: string }[] {
  const result: { tone: 'error' | 'warn' | ''; label: string }[] = []
  if (item.attention > 0) result.push({ tone: 'error', label: `Нужно действие: ${item.attention}` })
  const check = item.rows - item.confirmed - item.pending
  if (check > 0) result.push({ tone: 'warn', label: `Проверить ОКТРУ: ${check}` })
  const ready = item.confirmed - item.sent
  if (result.length === 0 && ready > 0) result.push({ tone: '', label: `Готовы к отправке: ${ready}` })
  return result
}

// Вкладка списка партий (взаимоисключающие): требует действия → готова → в работе.
export function batchTab(item: Pick<NctBatchSummary, 'rows' | 'completed' | 'attention'>): 'action' | 'work' | 'done' {
  if (item.attention > 0) return 'action'
  if (item.rows > 0 && item.completed === item.rows) return 'done'
  return 'work'
}

// Группа списка партий по локальной календарной дате создания.
export function dateGroup(iso: string, now: Date): 'Сегодня' | 'Вчера' | 'Ранее' {
  const day = new Date(iso).toDateString()
  if (day === now.toDateString()) return 'Сегодня'
  if (day === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return 'Вчера'
  return 'Ранее'
}
