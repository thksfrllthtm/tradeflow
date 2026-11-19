import { createPhotoStore } from './photoStore'
import { REVIEW_CHECK_KEY } from './reviewCheck'
import { todayIso } from '@/shared/lib/dates'
import { GoodsCalculationResult, GoodsItemInput, GoodsParams } from '@/shared/types/goods'

// Черновик сметы товаров в браузере: параметры, строки и результат расчёта — в localStorage,
// фотографии — в IndexedDB. Ключи не менять: по ним читаются уже сохранённые черновики
// (в имени осталось «gloves-copy» от первой версии калькулятора; переименование потеряло бы
// несохранённые на сервере правки сотрудников).
export const PARAMS_KEY = 'tradeflow.gloves-copy.params'
export const ITEMS_KEY = 'tradeflow.gloves-copy.items'
export const RESULT_KEY = 'tradeflow.gloves-copy.result'
export const FILE_KEY = 'tradeflow.gloves-copy.file'
// Есть правки, которых нет на сервере. Ставится, только когда черновик отличается от сохранённого.
export const LOCAL_UPDATED_KEY = 'tradeflow.gloves-copy.localUpdatedAt'

// Ключи localStorage черновика: у каждой сметы свой набор с суффиксом id.
export function storageKey(base: string, estimateId: number) {
  return `${base}.${estimateId}`
}

// Копии смет в браузере, которые можно удалить: смета целиком лежит на сервере.
const PRUNABLE_KEYS = [PARAMS_KEY, ITEMS_KEY, RESULT_KEY, FILE_KEY, REVIEW_CHECK_KEY]

// Удаляет копии чужих смет (id ≠ keepEstimateId), иначе они копятся навсегда и localStorage
// упирается в предел. Смету с отметкой LOCAL_UPDATED_KEY не трогаем: в браузере есть правки,
// которых нет на сервере. Без отметки при открытии сметы всё равно берётся серверная версия.
// Возвращает число удалённых ключей.
export function pruneDrafts(keepEstimateId: number): number {
  try {
    const stale: string[] = []
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index) ?? ''
      const match = /^(.+)\.(\d+)$/.exec(key)
      if (!match || !PRUNABLE_KEYS.includes(match[1])) continue
      const id = Number(match[2])
      if (id !== keepEstimateId && localStorage.getItem(storageKey(LOCAL_UPDATED_KEY, id)) === null) stale.push(key)
    }
    stale.forEach((key) => localStorage.removeItem(key))
    return stale.length
  } catch {
    return 0
  }
}

// Запись черновика: при переполнении хранилища удаляем копии других смет и пробуем ещё раз.
// Повторная ошибка уходит вызывающему — он сам сообщает, что сохранить не удалось.
export function setDraftItem(key: string, value: string, keepEstimateId: number) {
  try {
    localStorage.setItem(key, value)
  } catch {
    pruneDrafts(keepEstimateId)
    localStorage.setItem(key, value)
  }
}

// Предел для запасного сохранения строк вместе с фото в localStorage.
export const MAX_LOCAL_STORAGE_CHARS = 4_000_000

// Последний результат расчёта (фото в нём нет): смета снова открывается на этапе результата
// с ценами, изменёнными на этом этапе.
export function storedResult(estimateId: number): GoodsCalculationResult | null {
  try {
    const raw = localStorage.getItem(storageKey(RESULT_KEY, estimateId))
    const value = raw ? JSON.parse(raw) as GoodsCalculationResult : null
    return value && Array.isArray(value.items) && value.totals ? value : null
  } catch {
    return null
  }
}

// Черновик без фото — чтобы сравнить его с сохранённым на сервере.
export function draftSnapshot(params: GoodsParams, items: GoodsItemInput[], result: GoodsCalculationResult | null) {
  return JSON.stringify({ params, items: items.map(({ photoUrl: _photoUrl, photoUrls: _photoUrls, ...item }) => item), result })
}

export const goodsPhotoStore = createPhotoStore('tradeflow-gloves-copy-photos')

export function emptyParams(): GoodsParams {
  return { assessmentDate: todayIso(), origin: '', usdKzt: '', eurKzt: '', deliveryMode: 'none', wagons: '', wagonTariffUsd: '420', deliveryTotalUsd: '', packageWeightKg: '0.3', customsFeeKzt: '', mrp: '4325', feeMultiplier: '6', cashUsd: '', directoryCoefficientOnly: true, genericItems: true, customsValueMode: 'invoice', sirWeight: 'net', sirDiscountPercent: '', sirCountry: 'CN' }
}

export function normalizeParams(value: Partial<GoodsParams>): GoodsParams {
  const defaults = emptyParams()
  const result = { ...defaults, ...value }
  // Новая смета приходит с сервера с пустыми полями: подставляем значения по умолчанию
  // (сегодняшняя дата, без доставки, МРП и множитель сбора), чтобы не вводить их каждый раз.
  for (const field of ['assessmentDate', 'deliveryMode', 'wagonTariffUsd', 'mrp', 'feeMultiplier'] as const) {
    if (!String(result[field] ?? '').trim()) Object.assign(result, { [field]: defaults[field] })
  }
  return result
}

export function storedParams(estimateId: number): GoodsParams {
  try {
    const raw = localStorage.getItem(storageKey(PARAMS_KEY, estimateId))
    if (!raw) return emptyParams()
    return normalizeParams(JSON.parse(raw) as Partial<GoodsParams>)
  } catch {
    return emptyParams()
  }
}

export function storedItems(estimateId: number): GoodsItemInput[] {
  try {
    const raw = localStorage.getItem(storageKey(ITEMS_KEY, estimateId))
    if (!raw) return []
    const value = JSON.parse(raw)
    return Array.isArray(value) ? ensureItemIds(value) : []
  } catch {
    return []
  }
}

export function ensureItemIds(value: GoodsItemInput[]): GoodsItemInput[] {
  const stamp = Date.now()
  return value.map((item, index) => {
    // ИТП принадлежит карточке товара, а не самому коду ТН ВЭД. Старые
    // черновики могли сохранить ИТП после автоматического сопоставления кода,
    // поэтому очищаем его у строк без явно выбранного товара.
    const hasProduct = Number(item.productDirectoryId ?? 0) > 0
    const directorySnapshot = item.directorySnapshot ? { ...item.directorySnapshot } : undefined
    if (!hasProduct && directorySnapshot) delete directorySnapshot.companyCoefficient
    const normalized: GoodsItemInput = {
      ...item,
      // The editable price on the result screen is temporary. The input rows
      // must keep the original source data so a new calculation starts from it:
      // the price from the Excel file, if the row had one.
      pricePerPair: item.sourcePricePerPair ?? '',
      coefficient: hasProduct ? (item.coefficient ?? '') : '',
      directorySnapshot,
      costInput: item.costInput ?? '',
      costCurrency: item.costCurrency ?? '',
      extraExpenses: item.extraExpenses ?? '',
      customsValueDirectKzt: item.customsValueDirectKzt ?? '',
      deliveryAlreadyInCost: item.deliveryAlreadyInCost ?? false,
      photoUrls: Array.isArray(item.photoUrls) ? item.photoUrls : item.photoUrl ? [item.photoUrl] : [],
    }
    return normalized.id ? normalized : { ...normalized, id: `glove-restored-${item.sourceRow || 0}-${index}-${stamp}` }
  })
}
