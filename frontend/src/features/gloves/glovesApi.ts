import { request } from '@/shared/api/client'
import { saveResponse } from '@/shared/api/download'
import { GloveWagon, GoodsCalculationInput } from '@/shared/types/goods'

// «Перчатки»: список партий, разбор файлов поставщика, сверка с файлом вагона, справочник моделей, исходные файлы и документы
// партии (/api/gloves/*). Сама партия — смета товаров (goodsEstimatesApi).

export type GloveName = { name: string; code: string }
// Строка партии: числа приходят строками; suggestion — только у новой модели и только если ИИ ответил;
// savedBrand — марка модели в справочнике (у новой пусто).
export type GloveRow = {
  no: string; model: string; places: string; pairsPerPlace: string; pairs: string; placeKg: string; grossKg: string
  packText: string; brand: string; savedBrand: string; name: string; code: string; known: boolean
  suggestion?: GloveName & { why: string }
  glovePhoto: string; packPhoto: string
}
export type GloveParseResult = { rows: GloveRow[]; names: GloveName[]; wagon: GloveWagon | null; warnings: string[] | null }
export type GloveCheckRow = Pick<GloveRow, 'code' | 'places' | 'pairs' | 'grossKg'>
export type GloveModel = Pick<GloveRow, 'model' | 'name' | 'code' | 'brand'>
// Партия в списке: числа строками, пустая строка — значения нет (не рассчитана, касса не указана). ownerName — у администратора.
export type GloveBatchSummary = {
  id: number; number: string; invoiceDate: string; wagon: string; places: string; pairs: string
  totalCostUsd: string; customsPaymentsKzt: string; usdKzt: string; cashUsd: string; gapMin: string; gapMax: string
  // Рассчитаны не все строки: суммы и остаток кассы неполные.
  incomplete?: boolean
  ownerName?: string; updatedAt: string
}
export type GloveFileKind = 'detail' | 'wagon'
export type GloveFile = { kind: GloveFileKind; name: string; size: number }

async function failure(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({})) as { error?: { message?: string } }
  return Object.assign(new Error(body.error?.message ?? fallback), { status: response.status })
}

// Адрес скачивания исходного файла партии.
export const gloveFileUrl = (id: number, kind: GloveFileKind) => `/api/gloves/batches/${id}/files/${kind}`

export const glovesApi = {
  batches: async () => (await request<{ batches: GloveBatchSummary[] | null }>('/api/gloves/batches')).batches ?? [],
  parse: async (detail: File, wagon: File | null): Promise<GloveParseResult> => {
    const form = new FormData()
    form.append('detail', detail)
    if (wagon) form.append('wagon', wagon)
    const response = await fetch('/api/gloves/parse', { method: 'POST', credentials: 'include', body: form })
    if (!response.ok) throw await failure(response, 'Не удалось прочитать файлы')
    return response.json() as Promise<GloveParseResult>
  },
  // Только файл вагона: строки партии уже прочитаны, и правки в них остаются.
  parseWagon: async (wagon: File): Promise<GloveWagon> => {
    const form = new FormData()
    form.append('wagon', wagon)
    const response = await fetch('/api/gloves/parse-wagon', { method: 'POST', credentials: 'include', body: form })
    if (!response.ok) throw await failure(response, 'Не удалось прочитать файл вагона')
    return (await response.json() as { wagon: GloveWagon }).wagon
  },
  files: async (id: number) => (await request<{ files: GloveFile[] | null }>(`/api/gloves/batches/${id}/files`)).files ?? [],
  saveFiles: async (id: number, detail: File, wagon: File | null): Promise<void> => {
    const form = new FormData()
    form.append('detail', detail)
    if (wagon) form.append('wagon', wagon)
    const response = await fetch(`/api/gloves/batches/${id}/files`, { method: 'PUT', credentials: 'include', body: form })
    if (!response.ok) throw await failure(response, 'Не удалось сохранить файлы')
  },
  check: (rows: GloveCheckRow[], wagon: GloveWagon) =>
    request<{ warnings: string[] | null }>('/api/gloves/check', { method: 'POST', body: JSON.stringify({ rows, wagon }) }).then((body) => body.warnings ?? []),
  saveModels: (models: GloveModel[]) => request<void>('/api/gloves/models', { method: 'POST', body: JSON.stringify({ models }) }),
  // Скачивает архив документов партии. pdf — почему PDF нет в архиве: missing — нет конвертера, failed — он не справился; пусто — PDF есть.
  documents: async (input: GoodsCalculationInput, fallbackName: string): Promise<{ pdf: string }> => {
    const response = await fetch('/api/gloves/documents', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    if (!response.ok) throw await failure(response, 'Не удалось подготовить документы')
    await saveResponse(response, fallbackName)
    return { pdf: response.headers.get('X-Gloves-Pdf') ?? '' }
  },
}
