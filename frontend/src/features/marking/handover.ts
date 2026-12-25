import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'

// Окно «Передать клиенту» (HandoverDialog) без React: кому передают, что уходит на сервер, что ещё не заполнено.

// Покупатель акта — клиент заказа; bin — его запомненный ИИН/БИН, нет — пусто.
export type HandoverBuyer = { clientId: number; name: string; bin: string }

const BIN = /^\d{12}$/
// Год — 20ГГ, как на сервере: «26» в поле даты браузер отдаёт как 0026.
const DATE = /^20\d{2}-\d{2}-\d{2}$/

// Что остаётся в поле ИИН/БИН от набранного или вставленного: только цифры, первые 12 — «1234 5678 9012» вставляется целиком.
export const binDigits = (text: string) => text.replace(/\D/g, '').slice(0, 12)

// Покупатели строк передачи — каждый клиент один раз, по порядку появления; у строки без клиента покупателя нет.
export function handoverBuyers(rows: BillProgress[]): HandoverBuyer[] {
  const buyers = new Map<number, HandoverBuyer>()
  for (const { clientId, clientName, clientBin } of rows) {
    if (clientId && clientId > 0 && !buyers.has(clientId)) buyers.set(clientId, { clientId, name: clientName, bin: clientBin ?? '' })
  }
  return [...buyers.values()]
}

// Форма — в том виде, в каком уходит на сервер: без лишних пробелов.
export function handoverDetails({ sellerBin, operationType, paperNumber, paperDate, buyers }: HandoverDetails): HandoverDetails {
  return { sellerBin: sellerBin.trim(), operationType, paperNumber: paperNumber.trim(), paperDate, buyers: buyers.map(({ clientId, bin }) => ({ clientId, bin: bin.trim() })) }
}

// Подпись поля покупателя: когда их несколько — с именем, иначе не понять, чьё это поле.
export const buyerLabel = ({ name }: HandoverBuyer, buyers: HandoverBuyer[]) => buyers.length > 1 ? `ИИН/БИН покупателя «${name}»` : 'ИИН/БИН покупателя'

// Что осталось заполнить или исправить — по порядку окна; ИИН/БИН — ровно 12 цифр, как у сервера; дата необязательна, но
// введённая — с годом 20ГГ.
export function missingHandover(details: HandoverDetails, buyers: HandoverBuyer[]): string[] {
  return [
    ...BIN.test(details.sellerBin) ? [] : ['ИИН/БИН продавца'],
    ...buyers.flatMap((buyer) => BIN.test(details.buyers.find((one) => one.clientId === buyer.clientId)?.bin ?? '') ? [] : [buyerLabel(buyer, buyers)]),
    ...!details.paperDate || DATE.test(details.paperDate) ? [] : ['дата документа'],
  ]
}
