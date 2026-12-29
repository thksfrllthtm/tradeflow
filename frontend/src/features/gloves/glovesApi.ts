import { request } from '@/shared/api/client'
import { saveResponse } from '@/shared/api/download'
import { GoodsCalculationInput } from '@/shared/types/goods'

// «Перчатки»: разбор файлов поставщика, сверка с файлом вагона, справочник моделей и документы партии (/api/gloves/*).

export type GloveName = { name: string; code: string }
// Строка партии: числа приходят строками; suggestion — только у новой модели и только если ИИ ответил;
// savedBrand — марка модели в справочнике (у новой пусто).
export type GloveRow = {
  no: string; model: string; places: string; pairsPerPlace: string; pairs: string; placeKg: string; grossKg: string
  packText: string; brand: string; savedBrand: string; name: string; code: string; known: boolean
  suggestion?: GloveName & { why: string }
  glovePhoto: string; packPhoto: string
}
type WagonLine = { group: string; name: string; places: string; pairs: string; grossKg: string }
export type GloveWagon = { lines: WagonLine[]; total: WagonLine | null }
export type GloveParseResult = { rows: GloveRow[]; names: GloveName[]; wagon: GloveWagon | null; warnings: string[] | null }
export type GloveCheckRow = Pick<GloveRow, 'code' | 'places' | 'pairs' | 'grossKg'>
export type GloveModel = Pick<GloveRow, 'model' | 'name' | 'code' | 'brand'>

async function failure(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({})) as { error?: { message?: string } }
  return Object.assign(new Error(body.error?.message ?? fallback), { status: response.status })
}

export const glovesApi = {
  parse: async (detail: File, wagon: File | null): Promise<GloveParseResult> => {
    const form = new FormData()
    form.append('detail', detail)
    if (wagon) form.append('wagon', wagon)
    const response = await fetch('/api/gloves/parse', { method: 'POST', credentials: 'include', body: form })
    if (!response.ok) throw await failure(response, 'Не удалось прочитать файлы')
    return response.json() as Promise<GloveParseResult>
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
