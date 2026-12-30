import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { changesSince, requestsFor } from '@/features/goods/lib/draftPatch'
import { emptyParams } from '@/features/goods/lib/draftStorage'
import { buildGloveItems, emptyMapping, matchImportedTnvedCodes } from '@/features/goods/lib/importMapping'
import { DEFAULT_PACKAGE_WEIGHT } from '@/features/goods/lib/netWeight'
import { todayIso } from '@/shared/lib/dates'
import { mergeStoredPhotos } from '@/shared/lib/itemPhotos'
import { GloveWagon, GoodsItemInput, GoodsParams } from '@/shared/types/goods'
import { GloveRow } from '../glovesApi'

export type GloveForm = { number: string; invoiceDate: string; cashUsd: string; deliveryUsd: string; wagon: string }
export type GloveEstimateRow = Pick<GloveRow, 'model' | 'name' | 'code' | 'brand' | 'pairs' | 'places' | 'pairsPerPlace' | 'grossKg' | 'glovePhoto' | 'packPhoto'>

const fields = ['name', 'code', 'pairs', 'places', 'pairsPerPlace', 'grossKg'] as const
const mapping = { ...emptyMapping(), ...Object.fromEntries(fields.map((field) => [field, field])) }

// Партия перчаток → параметры и строки обычной сметы. Строки собирает загрузка Excel (buildGloveItems) — как файл без колонки
// нетто: его считает сервер (брутто − места × 0,3 кг). Марка в строку сметы не попадает: разная марка внутри одного кода делит
// его цену при подборе, а у перчаток одного кода цена одна. Марки (для документов), модели и файл вагона — в params.gloves.
export function buildGloveEstimate(rows: GloveEstimateRow[], form: GloveForm, wagon: GloveWagon | null, usdKzt: string): { params: GoodsParams; items: GoodsItemInput[]; photos: Record<string, string[]> } {
  const items = buildGloveItems(
    rows.map((row, index) => ({ sourceRow: index + 1, included: true, values: Object.fromEntries(fields.map((field) => [field, row[field]])) })),
    [], mapping, DEFAULT_PACKAGE_WEIGHT, 0)
  const photos: Record<string, string[]> = {}
  const brands: Record<string, string> = {}
  const models: Record<string, string> = {}
  items.forEach(({ id = '' }, index) => {
    const row = rows[index]
    const rowPhotos = [row.glovePhoto, row.packPhoto].filter(Boolean)
    if (rowPhotos.length > 0) photos[id] = rowPhotos
    if (row.brand.trim()) brands[id] = row.brand.trim()
    if (row.model.trim()) models[id] = row.model.trim()
  })
  return {
    items,
    photos,
    params: {
      ...emptyParams(),
      usdKzt,
      deliveryMode: 'total',
      deliveryTotalUsd: form.deliveryUsd,
      resultTools: { budget: { amount: form.cashUsd, gapMin: '35', gapMax: '45', gapMode: 'under', priceDecimals: 4 } },
      gloves: { number: form.number.trim(), invoiceDate: form.invoiceDate, wagon: form.wagon.trim(), brands, models, ...(wagon && { wagonTotals: wagon }) },
    },
  }
}

// Создаёт смету партии, рассчитывает и сохраняет её; возвращает id. Ошибки расчёта отдельных строк не мешают — они видны в смете.
// Курс берётся до расчёта: подстановка курса в открытой смете сбросила бы результат.
export async function createGloveEstimate(rows: GloveEstimateRow[], form: GloveForm, wagon: GloveWagon | null): Promise<number> {
  const today = todayIso()
  const { rate } = await goodsEstimatesApi.usdRate(today)
  const { params, items: built, photos } = buildGloveEstimate(rows, form, wagon, rate)
  const { items } = await matchImportedTnvedCodes(built)
  const { id } = await goodsEstimatesApi.create({ name: form.number.trim(), client: '', assessmentDate: today })
  try {
    const result = await goodsEstimatesApi.calculate({ ...params, items })
    // На сервере ещё ничего нет — уходит всё целиком, фото порциями (как при автосохранении).
    const changes = changesSince({ input: {}, result: '', photos: new Map() }, { params, items: mergeStoredPhotos(items, photos), result, source: null })
    for (const patch of changes ? requestsFor(changes) : []) await goodsEstimatesApi.patchDraft(id, patch)
    return id
  } catch (reason) {
    // Недосохранённую смету убираем: повторное нажатие создало бы вторую с тем же номером.
    await goodsEstimatesApi.remove(id).catch(() => undefined)
    throw reason
  }
}
