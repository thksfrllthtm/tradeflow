import { request } from '@/shared/api/client'

// «Получение NTIN»: партии из инвойсов → заявки в Национальном каталоге товаров → NTIN (только администратор).

// Поля заявки под кодами атрибутов НКТ; страна и единица — названиями, quantity — код единицы (Штука — 796).
export type NctFields = {
  oktru: string
  name_ru: string
  name_kk: string
  short_name_ru: string
  country: string
  measure_unit: string
  quantity: string
  tnved: string
  a4282e5d: string
  // Штрих-код товара (нужен обуви); пусто — заявка без него.
  gtin: string
}

export type OktruCandidate = { code: string; name: string; confidence: number; reason: string; source: 'memory' | 'ai' | 'search' }

export type NctStatus = 'draft' | 'creating' | 'new' | 'onModeration' | 'accepted' | 'underRevision' | 'rejected' | 'cancelled'
  | 'readyToPublish' | 'existingProductSelected' | 'completed'

export type RevisionDetail = { attributeCode: string; value: string; comment: string }
export type StatusDetail = {
  code?: string
  value?: string
  comment?: string
  reason?: string
  revisionDetails?: RevisionDetail[]
  photoModeration?: { score: number; comment: string }
  nextAction?: { method: string; endpoint: string; description: string }
}
export type Duplicate = { orderNumber: number; name: string; brand: string; gtin: string; ntin: string; similarity: number }

export type NctRow = {
  id: number
  sourceRow: number
  source: { name: string; hsCode: string; manufacturer: string }
  fields: NctFields
  oktruCandidates: OktruCandidate[]
  oktruState: 'pending' | 'done' | 'failed'
  oktruConfirmed: boolean
  oktruName: string
  requestId: number | null
  status: NctStatus
  ntin: string
  productUrl: string
  statusDetail: StatusDetail
  duplicates: Duplicate[]
  error: string
  updatedAt: string
}

export type NctHistory = { rowId: number; status: NctStatus; comment: string; createdAt: string }
// createdByName — имя (или email) загрузившего; нет у бэкенда до этой версии.
export type NctBatch = { id: number; name: string; company: string; invoiceNumber: string; createdAt: string; createdByName?: string; rows: NctRow[]; history: NctHistory[] }
export type NctBatchSummary = { id: number; name: string; company: string; invoiceNumber: string; createdByName: string; createdAt: string; rows: number; sent: number; completed: number; confirmed: number; attention: number; pending: number; waiting: number }
// companies — компании с ключом НКТ (NCT_API_KEY_<компания> на сервере): от имени одной из них подаются заявки партии.
export type NctModuleStatus = { configured: boolean; companies: string[]; baseUrl: string; aiConfigured: boolean; dictionaries: Record<'oktru' | 'country' | 'measure_unit', number> }
export type NctSettings = { measureUnit: string; units: string[]; autoDuplicateThreshold: number }
export type NctUnit = { code: string; name: string }
// Номера колонок (с 1) и строки Excel, отмеченные в предпросмотре; gtin — необязательная колонка (0 — не выбрана).
// shoes — инвойс обуви: колонка GTIN обязательна, строки партии без GTIN в НКТ не отправляются.
export type NctMapping = { sheet: string; headerRow: number; name: number; hsCode: number; manufacturer: number; gtin: number; shoes: boolean; rows: number[] }

async function upload<T>(path: string, form: FormData, fallback: string): Promise<T> {
  const response = await fetch(path, { method: 'POST', credentials: 'include', body: form })
  const body = await response.json().catch(() => ({})) as T & { error?: { message?: string } }
  if (!response.ok) throw new Error(body.error?.message ?? fallback)
  return body
}

export const nctApi = {
  status: () => request<NctModuleStatus>('/api/nct/status'),
  settings: () => request<NctSettings>('/api/nct/settings'),
  saveSettings: (settings: NctSettings) => request<NctSettings>('/api/nct/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  importDictionaries: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return upload<{ counts: Record<string, number> }>('/api/nct/dictionaries/import', form, 'Не удалось загрузить справочники').then((body) => body.counts)
  },
  units: () => request<{ items: NctUnit[] }>('/api/nct/units').then((body) => body.items),
  countries: () => request<{ items: NctUnit[] }>('/api/nct/countries').then((body) => body.items),
  searchOktru: (query: string) => request<{ items: { code: string; name: string }[] }>(`/api/nct/oktru?q=${encodeURIComponent(query)}`).then((body) => body.items),
  refreshDictionaries: () => request<{ counts: Record<string, number> }>('/api/nct/dictionaries/refresh', { method: 'POST' }).then((body) => body.counts),
  // pending и waiting есть только у нового бэкенда: Vercel выкатывается раньше Render, а превью ветки ходит в прод —
  // до его обновления считаем по-старому.
  batches: () => request<{ items: NctBatchSummary[] }>('/api/nct/batches').then((body) => body.items.map((item) => ({
    ...item, pending: item.pending ?? 0, waiting: item.waiting ?? Math.max(item.sent - item.completed - item.attention, 0),
  }))),
  createBatch: (file: File, invoiceNumber: string, company: string, mapping: NctMapping) => {
    const form = new FormData()
    form.append('file', file)
    form.append('invoiceNumber', invoiceNumber)
    form.append('company', company)
    form.append('mapping', JSON.stringify(mapping))
    return upload<{ id: number }>('/api/nct/batches', form, 'Не удалось создать партию').then((body) => body.id)
  },
  batch: (id: number) => request<NctBatch>(`/api/nct/batches/${id}`),
  removeBatch: (id: number) => request<void>(`/api/nct/batches/${id}`, { method: 'DELETE' }),
  exportPath: (id: number, format: 'result' | 'import') => `/api/nct/batches/${id}/export?format=${format}`,
  updateRow: (id: number, fields: NctFields, oktruConfirmed: boolean) =>
    request<NctRow>(`/api/nct/rows/${id}`, { method: 'PATCH', body: JSON.stringify({ fields, oktruConfirmed }) }),
  // «Изменить для всех»: страна или единица в строках партии одним запросом (rowIds пусто — во всех); ответ — сколько изменено.
  setRows: (batchId: number, rowIds: number[], field: 'country' | 'measure_unit', value: string) =>
    request<{ updated: number }>(`/api/nct/batches/${batchId}/rows/set`, { method: 'POST', body: JSON.stringify({ rowIds, field, value }) }).then((body) => body.updated),
  confirmRows: (rowIds: number[]) => request<{ confirmed: number }>('/api/nct/rows/confirm', { method: 'POST', body: JSON.stringify({ rowIds }) }).then((body) => body.confirmed),
  send: (rowIds: number[]) => request<void>('/api/nct/send', { method: 'POST', body: JSON.stringify({ rowIds }) }),
  refresh: () => request<void>('/api/nct/refresh', { method: 'POST' }),
  decide: (id: number, decision: 'CONTINUE' | 'USE_EXISTING', ntin = '') =>
    request<void>(`/api/nct/rows/${id}/duplicate-decision`, { method: 'POST', body: JSON.stringify({ decision, ntin }) }),
  publish: (id: number) => request<void>(`/api/nct/rows/${id}/publish`, { method: 'POST' }),
  reset: (id: number) => request<void>(`/api/nct/rows/${id}/reset`, { method: 'POST' }),
  // «Создать заново»: отклонённая заявка без NTIN → строка снова черновик, отправляется новой заявкой.
  recreate: (id: number) => request<void>(`/api/nct/rows/${id}/recreate`, { method: 'POST' }),
  deleteRequest: (id: number) => request<void>(`/api/nct/rows/${id}/request`, { method: 'DELETE' }),
  cancel: (id: number) => request<void>(`/api/nct/rows/${id}/cancel`, { method: 'POST' }),
}
