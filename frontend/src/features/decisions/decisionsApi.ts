import { request } from '@/shared/api/client'
import { CodeDecision } from '@/shared/tnved/decisions'

// База решений «товар из инвойса → код ТН ВЭД»: проверенные примеры с фото и обоснованием.

export type DecisionStats = { pending: number; verified: number; rejected: number; agentChecked: number; agentCorrect: number }

export type DecisionInput = {
  invoiceName: string
  supplierName?: string
  finalName?: string
  code: string
  reason?: string
  quote?: string
  sourceUrl?: string
  unitNetKg?: string
  unitPriceUsd?: string
  photos?: string[]
  thumb?: string
  estimateId?: number
  itemId?: string
  note?: string
}

type DecisionEdit = Partial<{ code: string; finalName: string; invoiceName: string; supplierName: string; unitPriceUsd: string; reason: string; note: string }>


export const decisionSourceLabels: Record<CodeDecision['source'], string> = { agent: 'подбор ИИ', manual: 'вручную', import: 'импорт' }

export const decisionsApi = {
  list: (params: { status?: string; q?: string; agentWrong?: boolean; offset?: number; limit?: number }) => {
    const query = new URLSearchParams()
    if (params.status) query.set('status', params.status)
    if (params.q) query.set('q', params.q)
    if (params.agentWrong) query.set('agentWrong', 'true')
    query.set('offset', String(params.offset ?? 0))
    query.set('limit', String(params.limit ?? 50))
    return request<{ items: CodeDecision[]; total: number; stats: DecisionStats }>(`/api/code-decisions?${query}`)
  },
  stats: () => request<DecisionStats>('/api/code-decisions/stats'),
  get: (id: number) => request<CodeDecision>(`/api/code-decisions/${id}`),
  // duplicate — этот товар сметы уже был в базе: вернулась прежняя запись, новая не создана.
  create: (input: DecisionInput) => request<CodeDecision & { duplicate?: boolean }>('/api/code-decisions', { method: 'POST', body: JSON.stringify(input) }),
  // Строки сметы, чей товар уже в базе решений: id строки → запись и строка, из которой её сохранили.
  estimateStatus: (estimateId: number) => request<{ items: Record<string, { decisionId: number; itemId: string; status: string }> }>(`/api/code-decisions/estimate/${estimateId}`).then((body) => body.items ?? {}),
  update: (id: number, edit: DecisionEdit) => request<CodeDecision>(`/api/code-decisions/${id}`, { method: 'PATCH', body: JSON.stringify(edit) }),
  verify: (id: number, edit: DecisionEdit = {}) => request<CodeDecision>(`/api/code-decisions/${id}/verify`, { method: 'POST', body: JSON.stringify(edit) }),
  reject: (id: number, note = '') => request<CodeDecision>(`/api/code-decisions/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  remove: (id: number) => request<void>(`/api/code-decisions/${id}`, { method: 'DELETE' }),
  removeMany: (ids: number[]) => request<{ deleted: number }>('/api/code-decisions/delete', { method: 'POST', body: JSON.stringify({ ids }) }),
  // replace — удалить всю базу перед этой порцией (только первая порция импорта с заменой);
  // keepDuplicates — не пропускать повторы (каждая порция импорта с заменой: файл загружается как есть).
  importRows: (rows: DecisionInput[], options: { replace?: boolean; keepDuplicates?: boolean } = {}) => request<{ created: number; skipped: number; errors: { row: number; message: string }[] }>('/api/code-decisions/import', { method: 'POST', body: JSON.stringify({ rows, ...options }) }),
}
