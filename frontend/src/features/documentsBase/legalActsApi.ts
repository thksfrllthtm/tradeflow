import { request } from '@/shared/api/client'

// Обновление локальной базы актов (только администратор): проверка, редакции на одобрение, предложенные коды
// для кодов прошлой редакции ТН ВЭД.

export type CheckFailure = { registryId: string; code: string; error: string }
export type Amendment = { amendingCode: string; actId: number; registryId: string; actCode: string; actRevision: string | null; amendingTitle: string; amendingDate: string | null; foundAt: string }
export type CheckReport = {
  changed?: { registryId: string; code: string; revisionId: number; attention?: string }[]
  failed?: CheckFailure[]
  apiProblems?: CheckFailure[]
  amendments?: Amendment[]
  scanErrors?: string[]
  expiring?: CheckFailure[]
}
export type LegalActsCheck = {
  id: number; trigger: 'manual' | 'schedule'; status: 'running' | 'done' | 'failed'; checked: number; changed: number; failed: number
  report: CheckReport; startedAt: string; finishedAt: string | null
}
export type RevisionRow = {
  id: number; actId: number; registryId: string; adiletCode: string; title: string; officialName: string; revisionDate: string | null
  source: string; sourceUrl: string; status: string; fetchedAt: string; attention: string; apiProblem: string; items: number; active: boolean
}
export type DiffRow = { code: string; section: string; text: string; requiredDoc: string; validFrom?: string; before?: string }
export type RevisionDiff = {
  addedRows: DiffRow[]; removedRows: DiffRow[]; changedRows: DiffRow[]; addedLines: string[]; removedLines: string[]
  counts: { Added: number; Removed: number; Changed: number; AddedLines: number; RemovedLines: number; OldRows: number; NewRows: number }
}
export type RevisionDetail = {
  id: number; actId: number; revisionDate: string | null; source: string; sourceUrl: string; status: string; fetchedAt: string
  parseReport: Record<string, unknown>; apiProblem: string; diff: Partial<RevisionDiff>; attention: string
}
export type SuggestionGroup = { codePrefix: string; suggestedCodes: string[] | null; suggestionSource: string; suggestionStatus: string; items: number; acts: string; quote: string }

// Локальная база актов: акты с действующей редакцией, строки перечня с цитатами, текст.
export type LegalActRow = {
  id: number; registryId: string; adiletCode: string; kind: string; scope: string; title: string; officialName: string; measureType: string
  validFrom: string | null; validTo: string | null; validToEstimated: boolean; activeRevisionId: number | null; revisionDate: string | null
  sourceUrl: string; items: number; needsReview: number
}
export type MeasureRow = {
  id: number; code: string; partial: boolean; exclusion: boolean; itemText: string; docText: string; requiredDoc: string; section: string; quote: string
  validFrom: string | null; validTo: string | null; needsReview: boolean; reviewNote: string; suggestedCodes: string[] | null; suggestionStatus: string
}

export const legalActsApi = {
  list: (q: string) => request<{ items: LegalActRow[] }>(`/api/legal-acts?q=${encodeURIComponent(q)}`),
  items: (revisionId: number) => request<{ items: MeasureRow[] }>(`/api/legal-acts/revisions/${revisionId}/items`),
  text: (revisionId: number) => request<{ text: string }>(`/api/legal-acts/revisions/${revisionId}/text`),
  check: () => request<LegalActsCheck>('/api/legal-acts/check', { method: 'POST' }),
  checks: () => request<{ items: LegalActsCheck[]; amendments: Amendment[] }>('/api/legal-acts/checks'),
  revisions: (status: string) => request<{ items: RevisionRow[] }>(`/api/legal-acts/revisions?status=${status}`),
  revision: (id: number) => request<RevisionDetail>(`/api/legal-acts/revisions/${id}`),
  approve: (id: number) => request<void>(`/api/legal-acts/revisions/${id}/approve`, { method: 'POST' }),
  reject: (id: number) => request<void>(`/api/legal-acts/revisions/${id}/reject`, { method: 'POST' }),
  resolveAmendment: (amendingCode: string, actId: number) =>
    request<void>('/api/legal-acts/amendments/resolve', { method: 'POST', body: JSON.stringify({ amendingCode, actId }) }),
  suggestions: () => request<{ items: SuggestionGroup[] }>('/api/legal-acts/suggestions'),
  applySuggestion: (codePrefix: string, code: string, reject = false) =>
    request<{ updated: number }>('/api/legal-acts/suggestions', { method: 'POST', body: JSON.stringify({ codePrefix, code, reject }) }),
}
