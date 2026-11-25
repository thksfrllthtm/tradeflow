// Веса групп для распределения бюджета. У группы может быть известная цена за единицу
// (прошлые сметы или оценка ИИ) и/или вес нетто одной единицы.
//
// Порядок: цена → вес нетто единицы → 1. Цена (USD) и вес (кг) — разные величины, их нельзя
// смешивать в одной пропорции. Поэтому если цены есть хотя бы у части групп, остальные
// переводятся в ту же шкалу: вес нетто × средняя (медианная) цена за кг по группам с ценой,
// а без веса — медианная цена. Если цен нет ни у кого — пропорционально весу нетто единицы.
// Выбросы прижимаются: цена кода за кг — не выше CODE_PRICE_PER_KG_LIMIT медиан, цены товаров
// одного кода — в пределах PRODUCT_PRICE_SPREAD раз от медианы (limitProductSpread).
export type GroupFacts = { key: string; price?: number | null; netPerUnit?: number | null }

// Во сколько раз цена товара может отличаться от медианы товаров своего кода (вверх и вниз).
export const PRODUCT_PRICE_SPREAD = 2
// Во сколько раз цена кода за кг может превышать медиану по кодам (только сверху).
// ponytail: законно дорогой код (электроника среди плитки) при ×10 тоже прижмётся; поднять порог
// или сверять с историей кода, если будут жалобы.
export const CODE_PRICE_PER_KG_LIMIT = 10

export type PricedItem = { price: number; netPerUnit?: number | null }

const positive = (value: number | null | undefined): value is number => value !== null && value !== undefined && Number.isFinite(value) && value > 0

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// Цены товаров одного кода: сравниваются цены за кг (если вес единицы есть у всех), иначе цены,
// и каждая зажимается в [медиана / PRODUCT_PRICE_SPREAD, медиана × PRODUCT_PRICE_SPREAD].
// Товары без цены возвращаются как есть и в медиане не участвуют.
export function limitProductSpread(items: PricedItem[]): number[] {
  const prices = items.map((item) => item.price)
  const valid = items.filter((item) => positive(item.price))
  if (valid.length < 2) return prices
  const perKg = valid.every((item) => positive(item.netPerUnit))
  const measure = (item: PricedItem) => perKg ? item.price / (item.netPerUnit as number) : item.price
  const middle = median(valid.map(measure)) as number
  return items.map((item) => {
    if (!positive(item.price)) return item.price
    const value = Math.min(Math.max(measure(item), middle / PRODUCT_PRICE_SPREAD), middle * PRODUCT_PRICE_SPREAD)
    return perKg ? value * (item.netPerUnit as number) : value
  })
}

export function resolveWeights(input: GroupFacts[]): Record<string, number> {
  // Цена за кг выше CODE_PRICE_PER_KG_LIMIT медиан прижимается к пределу; группы без веса не трогаются.
  const medianPerKg = median(input.filter((group) => positive(group.price) && positive(group.netPerUnit))
    .map((group) => (group.price as number) / (group.netPerUnit as number)))
  const groups = medianPerKg === null ? input : input.map((group) =>
    positive(group.price) && positive(group.netPerUnit) && group.price / group.netPerUnit > medianPerKg * CODE_PRICE_PER_KG_LIMIT
      ? { ...group, price: group.netPerUnit * medianPerKg * CODE_PRICE_PER_KG_LIMIT }
      : group)
  const weights: Record<string, number> = {}
  const priced = groups.filter((group) => positive(group.price))
  if (priced.length > 0) {
    const medianPrice = median(priced.map((group) => group.price as number)) as number
    const pricePerKg = median(priced.filter((group) => positive(group.netPerUnit)).map((group) => (group.price as number) / (group.netPerUnit as number)))
    groups.forEach((group) => {
      weights[group.key] = positive(group.price) ? group.price
        : positive(group.netPerUnit) && pricePerKg !== null ? group.netPerUnit * pricePerKg
        : medianPrice
    })
    return weights
  }
  const medianNet = median(groups.filter((group) => positive(group.netPerUnit)).map((group) => group.netPerUnit as number))
  groups.forEach((group) => {
    weights[group.key] = positive(group.netPerUnit) ? group.netPerUnit : medianNet ?? 1
  })
  return weights
}
