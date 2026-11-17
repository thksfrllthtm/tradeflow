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
  a4282e5d: 'Наименование производителя',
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

// Колонки инвойса по заголовкам: наименование, HC code, производитель (−1 — не найдена; сотрудник выберет сам).
export function guessColumns(headers: string[]): { name: number; hsCode: number; manufacturer: number } {
  const find = (test: (header: string) => boolean) => headers.findIndex((header) => test(header.toLowerCase()))
  return {
    name: find((h) => h.includes('наименование') || h.includes('品名') || h.includes('description')),
    hsCode: find((h) => /\bhs\b|\bhc\b|тн ?вэд|hs code|hc code|海关编码/.test(h)),
    manufacturer: find((h) => h.includes('производител') || h.includes('manufacturer') || h.includes('生产')),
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

// Состояние партии в списке партий — подписи как у вкладок партии: сначала то, что ждёт сотрудника, потом НКТ.
export function batchState(item: Pick<NctBatchSummary, 'rows' | 'sent' | 'completed' | 'attention'>): { tone: string; label: string; count?: number } {
  if (item.attention > 0) return { tone: 'warn', label: 'Нужно действие', count: item.attention }
  const inNct = item.sent - item.completed
  if (inNct > 0) return { tone: 'info', label: 'В НКТ', count: inNct }
  if (item.rows > 0 && item.completed === item.rows) return { tone: 'ok', label: 'Выполнено' }
  return { tone: '', label: 'Не отправлено' }
}
