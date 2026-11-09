import { request } from '@/shared/api/client'
import { AgentDocument, DocumentKind } from '@/features/goods/agent/agentApi'

// База документов (только администратор): что программа собрала по «Документам для ввоза» — ответы по
// кодам со всеми версиями, справки tnved.info и тексты актов, которые читали агенты.

export type DocumentsBaseSummary = { answers: number; codes: number; helps: number; acts: number }
export type DocumentsBaseItem = { code: string; product: string; savedAt: string; author: string; versions: number; yes: number; maybe: number; no: number; kinds: DocumentKind[] }
export type DocumentsBaseVersion = { id: number; product: string; description: string; documents: AgentDocument[]; sessionId: number | null; author: string; savedAt: string }
export type CachedPage = { url: string; title: string; fetchedAt: string | null; size: number; cached: boolean }
export type DocumentsBaseEntry = {
  code: string
  name: string
  versions: DocumentsBaseVersion[]
  help: { url: string; title: string; text: string; fetchedAt: string } | null
  acts: CachedPage[]
}

// Сравнение источников «Документов для ввоза» (TNVED_DOCUMENTS_SOURCE=both): справка tnved.info против
// локальной базы актов. Дешёвое — какие акты нашёл каждый источник; полное (fullRun) — меры обоих ответов.
export type ComparisonSummary = { total: number; full: number; fullMatched: number; needsTnvedOnly: number; needsLocalOnly: number; maybeDiff: number; knownDiff: number; actsTnvedOnly: number; actsLocalOnly: number }
// Готовность к переезду на локальную базу: ≥100 полных сравнений и 0 подтверждённых ошибок локальной базы.
export type MigrationReadiness = { fullComparisons: number; needsTnvedOnly: number; reviewed: number; localWrong: number; tnvedWrong: number }
export type ReviewVerdict = 'local_wrong' | 'tnved_wrong'
export type ComparisonAct = { key: string; tnvedTitle?: string; localTitle?: string; tnvedPositions: number; localPositions: number; side: 'both' | 'tnved' | 'local' }
export type MeasureDifference = {
  key: string; kind: string; type: 'same' | 'needs_tnved_only' | 'needs_local_only' | 'maybe' | 'known'
  tnvedMeasure?: string; tnvedApplies?: string; tnvedBasis?: string; localMeasure?: string; localApplies?: string; localBasis?: string
}
export type Comparison = {
  id: number; code: string; sessionId: number | null; fullRun: boolean; matched: number; needsTnvedOnly: number; needsLocalOnly: number; maybeDiff: number; knownDiff: number
  actsTnvedOnly: number; actsLocalOnly: number; localCostUsd: string; error: string; createdAt: string; acts: ComparisonAct[] | null; differences?: MeasureDifference[] | null
  reviews?: Record<string, ReviewVerdict>
}

const query = (q: string) => q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''

// Откуда «Документы для ввоза» берут меры: справка tnved.info, локальная база актов или оба (ответ по справке,
// сравнение в фоне).
export type DocumentsSource = 'tnved' | 'local' | 'both'

export const documentsBaseApi = {
  source: () => request<{ source: DocumentsSource }>('/api/tnved-agent/documents-base/source'),
  setSource: (source: DocumentsSource) =>
    request<{ source: DocumentsSource }>('/api/tnved-agent/documents-base/source', { method: 'PUT', body: JSON.stringify({ source }) }),
  list: (q: string) => request<{ summary: DocumentsBaseSummary; items: DocumentsBaseItem[] }>(`/api/tnved-agent/documents-base${query(q)}`),
  code: (code: string) => request<DocumentsBaseEntry>(`/api/tnved-agent/documents-base/codes/${code}`),
  comparisons: () => request<{ summary: ComparisonSummary; readiness: MigrationReadiness; items: Comparison[] }>('/api/tnved-agent/documents-base/comparison'),
  review: (id: number, key: string, verdict: ReviewVerdict) =>
    request<void>(`/api/tnved-agent/documents-base/comparison/${id}/review`, { method: 'POST', body: JSON.stringify({ key, verdict }) }),
  comparison: (id: number) => request<Comparison>(`/api/tnved-agent/documents-base/comparison/${id}`),
  sources: (q: string) => request<{ items: CachedPage[] }>(`/api/tnved-agent/documents-base/sources${query(q)}`),
}
