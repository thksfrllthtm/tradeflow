import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { decimalText } from '@/shared/lib/rounding'
import { BudgetRowAccess } from './distributeBudget'

// Проверка цен ИИ после подбора «По товарам»: ИИ видит готовые цены и называет явные выбросы.
// Проверка только снижает: правка принимается, если подобранная цена не меньше чем в 3 раза выше цены ИИ.
// Дешёвые цены не поднимаются (ИИ поднимал нормальную цену 0,3628 → 0,9604).
// Правок больше половины товаров — дело в размере кассы, не применяется ни одна.
// Меньше трёх товаров — проверки нет.
export const PRICE_CHECK_MIN_RATIO = 3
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
    if (price / item.unitPrice >= PRICE_CHECK_MIN_RATIO - 1e-9) accepted.push(item)
  })
  if (accepted.length > Object.keys(current).length * PRICE_CHECK_MAX_SHARE) return { accepted: [], tooMany: true }
  return { accepted, tooMany: false }
}

// Начало заметки строки, цену которой исправила проверка: по нему точка у цены другого цвета.
export const PRICE_CHECK_NOTE = 'Проверка ИИ: '

// Цена как в таблице: до 4 знаков без хвостовых нулей, запятая («0,12»).
const priceText = (value: number) => formatRuNumber(decimalText(value, 4))

// Заметка исправленной строки: «Проверка ИИ: было 0,33, ИИ поставил 0,12 — причина».
export function checkNote(was: number, now: number, reason: string): string {
  return `${PRICE_CHECK_NOTE}было ${priceText(was)}, ИИ поставил ${priceText(now)} — ${reason}`
}

// Название не длиннее 40 символов; режем по символам, а не по половинкам эмодзи и редких иероглифов.
const shortName = (name: string) => {
  const chars = [...name]
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : name
}

// Строка итога проверки:«выбросов нет» или первые 5 правок «Название было → стало» и «и ещё K».
// declined — сколько предложений ИИ не применено, потому что человек вернул товару прежнюю цену.
export function checkSummary(fixes: { name: string; was: number; now: number }[], declined = 0): string {
  if (fixes.length === 0) return declined > 0 ? `Проверка ИИ: правок нет, отменено вами: ${declined}` : 'Проверка ИИ: выбросов нет'
  const shown = fixes.slice(0, 5).map(({ name, was, now }) => `${shortName(name)} ${priceText(was)} → ${priceText(now)}`)
  if (fixes.length > shown.length) shown.push(`и ещё ${fixes.length - shown.length}`)
  return `Проверка ИИ исправила цены (${fixes.length}): ${shown.join('; ')}`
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
