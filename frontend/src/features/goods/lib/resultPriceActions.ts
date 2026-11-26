import { Dispatch, SetStateAction } from 'react'
import { GoodsCalculationResult, GoodsItemInput, GoodsResultTools, InvoicePrices } from '@/shared/types/goods'

type PriceState = {
  items: GoodsItemInput[]
  result: GoodsCalculationResult | null
  // Цены по инвойсу, запомненные на время ИТП и ИТС (resultTools.invoicePrices сметы).
  invoicePrices?: InvoicePrices
  previousBulkResult: GoodsCalculationResult | null
  setItems: Dispatch<SetStateAction<GoodsItemInput[]>>
  setResult: Dispatch<SetStateAction<GoodsCalculationResult | null>>
  setPreviousBulkResult: Dispatch<SetStateAction<GoodsCalculationResult | null>>
  // Пересчёт без замены исходных строк (updateInputItems = false).
  calculate: (itemsOverride?: GoodsItemInput[], updateInputItems?: boolean) => Promise<unknown>
}

// Поле строки в колонке цены таблицы результата: цена единицы или ИТС (USD за 1 кг, режим «по ИТС»).
export type PriceField = 'pricePerPair' | 'itsUsdPerKg'

// По ИТП и по ИТС сервер очищает цену в результате, поэтому цены по инвойсу (правка, подбор под кассу)
// запоминаются в смете (resultTools.invoicePrices) при переходе туда и возвращаются при возврате.
// base — цена строки сметы в момент перехода: если её с тех пор поменяли, остаётся новая. После открытия
// сметы цена строки — снова из Excel (ensureItemIds): это не правка, запомненная цена возвращается.
// Ограничение: цену, которую в ИТП вручную вернули ровно к значению из Excel, от перезагрузки не отличить —
// её тоже заменит запомненная.
const rowKey = (item: GoodsItemInput, index: number) => item.id ?? String(index)

// priced — те же строки с ценами текущего результата (withResultPrices).
export function rememberPrices(items: GoodsItemInput[], priced: GoodsItemInput[]): InvoicePrices {
  return Object.fromEntries(items.map((item, index) => [rowKey(item, index), { price: priced[index]?.pricePerPair ?? item.pricePerPair, base: item.pricePerPair }]))
}

export function withRememberedPrices(items: GoodsItemInput[], saved: InvoicePrices | undefined) {
  if (!saved) return items
  return items.map((item, index) => {
    const kept = saved[rowKey(item, index)]
    const untouched = kept && (item.pricePerPair === kept.base || item.pricePerPair === (item.sourcePricePerPair ?? ''))
    return untouched ? { ...item, pricePerPair: kept.price } : item
  })
}

// Режимы, где сервер очищает цену единицы в результате.
export const pricelessMode = (mode?: string) => mode === 'itp' || mode === 'its'

// Запомненные цены больше не нужны: строки сметы сменились или смета пересчитана в режиме с ценами.
export const withoutInvoicePrices = <T extends { resultTools?: GoodsResultTools }>(params: T): T =>
  params.resultTools?.invoicePrices ? { ...params, resultTools: { ...params.resultTools, invoicePrices: undefined } } : params

// Этап 3: временные цены единицы — ручная правка, цены подбора под бюджет и откат; пересчёт с этими ценами.
export function resultPriceActions({ items, result, invoicePrices, previousBulkResult, setItems, setResult, setPreviousBulkResult, calculate }: PriceState) {
  // Строки с ценами текущего результата (правка, подбор под бюджет) — для пересчёта без потери этих цен.
  // Результат по ИТП или ИТС цен не содержит — тогда цены по инвойсу берутся из запомненных.
  function withResultPrices(list: GoodsItemInput[]) {
    const base = pricelessMode(result?.customsValueMode) ? withRememberedPrices(list, invoicePrices) : list
    return base.map((item, itemIndex) => ({ ...item, pricePerPair: result?.items[itemIndex]?.pricePerPair || item.pricePerPair }))
  }

  return {
    withResultPrices,

    // field — что правится в колонке цены: цена единицы или, в режиме «по ИТС», ИТС строки.
    changeResultPrice(index: number, value: string, field: PriceField = 'pricePerPair') {
      // Keep the edited value in the source rows as well as in the result. The
      // next row recalculation is built from `items`; without this mirror the
      // previous row still contains its old price and appears to disappear.
      setItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, [field]: value } : item))
      setResult((current) => current ? { ...current, items: current.items.map((item, itemIndex) => itemIndex === index ? { ...item, [field]: value } : item) } : current)
    },

    recalculateResultPrice(index: number, value: string, field: PriceField = 'pricePerPair') {
      // Остальные строки сохраняют цены текущего результата (после распределения бюджета),
      // иначе правка одной цены сбросила бы их к исходным. ИТС живёт в строках сметы (сохраняется с ними).
      const nextItems = withResultPrices(items).map((item, itemIndex) => itemIndex === index ? { ...item, [field]: value } : item)
      if (field === 'itsUsdPerKg') setItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, itsUsdPerKg: value } : item))
      setResult((current) => current ? { ...current, items: current.items.map((item, itemIndex) => itemIndex === index ? { ...item, [field]: value } : item) } : current)
      void calculate(nextItems, false)
    },

    // «ИТС на все» (режим «по ИТС»): один ИТС всем строкам, пересчёт с ценами текущего результата.
    applyItsToAll(value: string) {
      setItems((current) => current.map((item) => ({ ...item, itsUsdPerKg: value })))
      setResult((current) => current ? { ...current, items: current.items.map((item) => ({ ...item, itsUsdPerKg: value })) } : current)
      void calculate(withResultPrices(items).map((item) => ({ ...item, itsUsdPerKg: value })), false)
    },

    // Цены после распределения бюджета: прежний результат остаётся для отката.
    applyDistributedPrices(nextItems: GoodsItemInput[]) {
      if (result) setPreviousBulkResult(result)
      void calculate(nextItems, false)
    },

    // Сброс к ценам строк сметы — тоже откатывается кнопкой «Отменить».
    restoreInitialResult() {
      if (result) setPreviousBulkResult(result)
      void calculate(undefined, false)
    },

    undoLastPriceChange() {
      if (!previousBulkResult) return
      setResult(previousBulkResult)
      setPreviousBulkResult(null)
    },

    // «Учитывать строку в расчёте» в панели строки результата; смета пересчитывается с текущими ценами.
    setResultIncluded(index: number, included: boolean) {
      const nextItems = items.map((item, itemIndex) => itemIndex === index ? { ...item, excluded: !included } : item)
      setItems(nextItems)
      void calculate(withResultPrices(nextItems), false)
    },

    // Вариант антидемпинга строки: сохраняется в строке сметы, расчёт повторяется с ценами текущего результата.
    chooseAntiDumping(index: number, key: string) {
      const choice = key || undefined
      setItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, antiDumpingChoice: choice } : item))
      void calculate(withResultPrices(items.map((item, itemIndex) => itemIndex === index ? { ...item, antiDumpingChoice: choice } : item)), false)
    },
  }
}
