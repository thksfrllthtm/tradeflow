import { request } from '@/shared/api/client'
import { downloadFile } from '@/shared/api/download'
import type { Role } from '@/shared/types/user'

// «Склад маркировок» администратора: сводки по всем заказам. Всё — в штуках кодов; месяц — «2026-12», время — ISO.

export type SummaryBy = 'client' | 'importer'
export type PlaceName = 'moderation' | 'clients' | 'cargo' | 'importers' | 'transit' | 'client'
// Где коды сейчас (не за месяц). orders, applied, bills, waiting — только у своих мест.
export type WarehousePlace = { place: PlaceName; codes: number; rows: number; orders?: number; applied?: number; bills?: number; waiting?: number }
// Итоги месяца по клиенту или импортёру; id 0 — у заказа его нет. applied…client — сколько выданных за месяц кодов дошло до
// шага или дальше; written — списано за месяц, ours — из них за наш счёт.
export type SummaryRow = {
  id: number; name: string; role: Role | ''
  orders: number; rows: number; ordered: number; issued: number
  applied: number; sent: number; cargo: number; importer: number; circulated: number; client: number
  written: number; ours: number
}
export type Summary = { month: string; places: WarehousePlace[]; rows: SummaryRow[] }

// Вид накладной: клиент → логистика, логистика → импортёр, импортёр → клиент.
export type BillKind = 'cargo' | 'importer' | 'client'
export type StuckKind = 'unapplied' | 'bill' | 'disabled' | 'moderation' | 'free' | 'edit' | 'rows'
export type StuckRow = {
  kind: StuckKind; client: string; fileId: number; fileName: string; billKind: BillKind | ''; billId: number; rowNo: number
  since: string; codes: number; rows: number; turn: string; turnNote: string; days: number; limit: number
}

export type WriteoffReason = 'edit' | 'stage' | 'deleted' | 'unknown'
export type InsteadState = 'issued' | 'moderation' | 'open' | 'none' | 'gone'
// id 0 — событие не записано: плательщика не сменить, коды не скачать. deletedId — снимок удалённого заказа (0 — нет).
export type Writeoff = {
  id: number; at: string; fileId: number; fileName: string; deletedId: number; client: string
  sourceRow: number | null; rowNo: number | null; title: string; rowsCount: number
  reason: WriteoffReason; by: string; codes: number; ours: boolean; issuedAt: string | null
  fields: { label: string; before: string; after: string; changed: boolean }[]
  instead: { state: InsteadState; codes: number; at: string | null }
}

export type DeletedStage = 'draft' | 'moderation' | 'received'
export type DeletedOrder = {
  id: number; fileId: number; name: string; sheet: string; client: string; importer: string; author: string
  createdAt: string; deletedAt: string; deletedBy: string; rows: number; codes: number; stage: DeletedStage; writeoffId: number | null
}
export type DeletedLine = { no: number; values: Record<string, string>; pairs: number; stage: 'received' | 'processing' | 'rejected' | ''; stageNote: string; marks: number; applied: boolean }
export type DeletedOrderFull = DeletedOrder & { sentAt: string | null; fields: { key: string; label: string }[]; lines: DeletedLine[] }

export type Refusal = {
  at: string; billKind: BillKind; billId: number; from: string; to: string; what: 'refusal' | 'shortage'; codes: number; total: number
  reason: string; bySystem: boolean; outcome: 'resent' | 'open'; outcomeBillId: number; outcomeAt: string | null
}

export type CodeWhere = Exclude<PlaceName, 'moderation'> | 'written'
export type CodeStepName = 'issued' | 'applied' | 'sent' | 'cargo' | 'toImporter' | 'importer' | 'circulated' | 'handed' | 'client' | 'written'
export type CodeStep = { what: CodeStepName; at: string | null; who: string; billKind: BillKind | ''; billId: number; note: string }
export type FoundCode = {
  found: true; code: string; written: boolean; fileId: number; fileName: string; deletedId: number; client: string
  sourceRow: number; rowNo: number; title: string; where: CodeWhere; steps: CodeStep[]
}

const base = '/api/marking/warehouse'
const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`

export const warehouseApi = {
  summary: (month: string, by: SummaryBy) => request<Summary>(`${base}/summary${query({ month, by })}`),
  stuck: () => request<{ rows: StuckRow[] }>(`${base}/stuck`).then((body) => body.rows),
  writeoffs: (month: string) => request<{ rows: Writeoff[] }>(`${base}/writeoffs${query({ month })}`).then((body) => body.rows),
  // Кто платит за списанные коды: ours — за наш счёт, иначе клиент.
  setOurs: (id: number, ours: boolean) => request<undefined>(`${base}/writeoffs/${id}`, { method: 'PATCH', body: JSON.stringify({ ours }) }),
  downloadCodes: (id: number) => downloadFile(`${base}/writeoffs/${id}/codes`, 'Списанные коды.xlsx'),
  deleted: (month: string) => request<{ rows: DeletedOrder[] }>(`${base}/deleted${query({ month })}`).then((body) => body.rows),
  deletedOrder: (id: number) => request<DeletedOrderFull>(`${base}/deleted/${id}`),
  refusals: (month: string) => request<{ rows: Refusal[] }>(`${base}/refusals${query({ month })}`).then((body) => body.rows),
  code: (code: string) => request<FoundCode | { found: false }>(`${base}/code${query({ code })}`),
}
