import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'
import type { MarkingClient } from './markingApi'

// Окно «Передать клиенту» (HandoverDialog) без React: кому передают, что уходит на сервер, что ещё не заполнено.

// Покупатель акта — клиент заказа или другой, выбранный вместо него (orderClientId — клиент заказа, чьи строки ему уходят);
// bin — его запомненный ИИН/БИН, нет — пусто.
export type HandoverBuyer = { clientId: number; name: string; bin: string; orderClientId?: number }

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

// Из кого выбирают покупателя: первым — клиент заказа (даже без входа), дальше — остальные клиенты со входом, по имени.
export const buyerOptions = (buyer: HandoverBuyer, clients: MarkingClient[]): { id: number; name: string }[] => [
  { id: buyer.clientId, name: buyer.name },
  ...clients.filter((client) => !client.noLogin && client.id !== buyer.clientId).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
]

// Покупатели после выбора: picks — выбранный покупатель по id клиента заказа. Выбран клиент другого заказа этой же передачи — его
// ИИН/БИН тот же, что в его строке: у одного покупателя он один.
export function pickedBuyers(buyers: HandoverBuyer[], picks: Record<number, number>, clients: MarkingClient[]): HandoverBuyer[] {
  return buyers.map((buyer) => {
    const picked = clients.find((client) => client.id === picks[buyer.clientId])
    if (!picked || picked.id === buyer.clientId) return buyer
    const own = buyers.find((one) => one.clientId === picked.id)
    return { clientId: picked.id, orderClientId: buyer.clientId, name: picked.name, bin: (own ? own.bin : picked.bin) ?? '' }
  })
}

// Строки передачи с тем, кому коды реально уйдут, — для handOverText: выбирают только клиентов со входом, принять им есть кому.
export const pickedRows = (rows: BillProgress[], picked: HandoverBuyer[]): BillProgress[] => rows.map((row) => {
  const buyer = picked.find((one) => one.orderClientId !== undefined && one.orderClientId === row.clientId)
  return buyer ? { ...row, clientName: buyer.name, clientAccepts: true } : row
})

// Форма — в том виде, в каком уходит на сервер: без лишних пробелов.
export function handoverDetails({ sellerBin, operationType, paperNumber, paperDate, buyers }: HandoverDetails): HandoverDetails {
  return { sellerBin: sellerBin.trim(), operationType, paperNumber: paperNumber.trim(), paperDate, buyers: buyers.map(({ clientId, orderClientId, bin }) => ({ clientId, ...orderClientId && { orderClientId }, bin: bin.trim() })) }
}

// Подпись списка покупателя: когда их несколько — с именем клиента заказа, чьи коды передают.
export const pickLabel = ({ name }: HandoverBuyer, buyers: HandoverBuyer[]) => buyers.length > 1 ? `Покупатель «${name}»` : 'Покупатель'
// Подпись ИИН/БИН покупателя: когда их несколько — с именем, иначе не понять, чьё это поле.
export const buyerLabel = ({ name }: HandoverBuyer, buyers: HandoverBuyer[]) => buyers.length > 1 ? `ИИН/БИН покупателя «${name}»` : 'ИИН/БИН покупателя'

// Что осталось заполнить или исправить — по порядку окна; ИИН/БИН — ровно 12 цифр, как у сервера; дата необязательна, но
// введённая — с годом 20ГГ. Один покупатель вместо нескольких — в списке один раз: ИИН/БИН у него один.
export function missingHandover(details: HandoverDetails, buyers: HandoverBuyer[]): string[] {
  return [...new Set([
    ...BIN.test(details.sellerBin) ? [] : ['ИИН/БИН продавца'],
    ...buyers.flatMap((buyer) => BIN.test(details.buyers.find((one) => one.clientId === buyer.clientId)?.bin ?? '') ? [] : [buyerLabel(buyer, buyers)]),
    ...!details.paperDate || DATE.test(details.paperDate) ? [] : ['дата документа'],
  ])]
}
