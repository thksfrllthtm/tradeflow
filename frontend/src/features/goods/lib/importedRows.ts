import { GoodsItemInput } from '@/shared/types/goods'

const IMPORTED_FIELDS = ['name', 'code', 'pairs', 'places', 'pairsPerPlace', 'grossKg', 'netKg', 'pricePerPair', 'costInput'] as const

// Строка-заготовка: файл загружен, но колонки ещё не назначены — от строки есть только номер и фото.
export const isPlaceholderRow = (item: GoodsItemInput) =>
  Number(item.sourceRow ?? 0) > 0 && IMPORTED_FIELDS.every((field) => !String(item[field] ?? '').trim())

// Есть что проверять: хотя бы одна строка с данными из файла или добавленная вручную.
export const rowsReady = (items: GoodsItemInput[]) => items.some((item) => !isPlaceholderRow(item))
