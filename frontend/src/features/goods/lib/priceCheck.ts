import { BudgetRowAccess } from './distributeBudget'

// Проверка цен ИИ после подбора «По товарам»: ИИ видит готовые цены и называет явные выбросы.
// Правка принимается, только если цена ИИ отличается от подобранной не меньше чем в 2 раза.
// Правок больше половины товаров — дело в размере кассы, не применяется ни одна.
// Меньше трёх товаров — проверки нет.
export const PRICE_CHECK_MIN_RATIO = 2
export const PRICE_CHECK_MAX_SHARE = 0.5
export const PRICE_CHECK_MIN_PRODUCTS = 3

export type CheckedPrice = { id: string; unitPrice: number; reason: string }

// current — подобранная цена товара по id. Повтор id в ответе — берётся первая запись.
export function pickPriceCorrections(current: Record<string, number>, suggested: CheckedPrice[]): { accepted: CheckedPrice[]; tooMany: boolean } {
  const accepted: CheckedPrice[] = []
  const seen = new Set<string>()
  suggested.forEach((item) => {
    if (seen.has(item.id) || !Object.hasOwn(current, item.id)) return
    seen.add(item.id)
    const price = current[item.id]
    if (!(price > 0) || !Number.isFinite(item.unitPrice) || !(item.unitPrice > 0)) return
    if (Math.max(item.unitPrice / price, price / item.unitPrice) >= PRICE_CHECK_MIN_RATIO - 1e-9) accepted.push(item)
  })
  if (accepted.length > Object.keys(current).length * PRICE_CHECK_MAX_SHARE) return { accepted: [], tooMany: true }
  return { accepted, tooMany: false }
}

// Доступ, где строки с пометкой (исправленный товар) — своя группа: фиксируется только этот товар,
// остальные товары его кода подбираются свободно.
export function lockedAccess<T>(access: BudgetRowAccess<T>, lockOf: (row: T) => string | undefined): BudgetRowAccess<T> {
  return {
    ...access,
    getCode: (row) => {
      const lock = lockOf(row)
      return lock ? `${access.getCode(row).trim()}#${lock}` : access.getCode(row)
    },
  }
}

// Подпись состава товаров (FNV-1a): в смете хранится она, а не весь запрос.
export function checkSignature(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`
}
