import { request } from '@/shared/api/client'
import { type ReturnedCodes, forImporter } from './importerShipmentsApi'
import type { SendError, ShipmentInput, ShipmentItem, StockShort } from './shipmentsApi'

// Строка склада импортёра — одна строка заказа (fileId, sourceRow) клиента clientName с кодами, которые импортёр
// принял от карго: accepted — у импортёра, не в обороте; circulated — в обороте, клиенту ещё не передано; handed — у
// клиента; clientWaiting — передано клиенту и ждёт его приёмки (нет — 0); returned — что вернул клиент, пока эти коды
// не переданы снова (нет — null). Порядок задаёт сервер.
export type ImporterStockRow = { fileId: number; fileName: string; fileCreatedAt: string; clientName: string; sourceRow: number; name: string; article: string; sizes: string; accepted: number; circulated: number; handed: number; clientWaiting?: number; returned?: ReturnedCodes | null }
// Операция импортёра над своими кодами: ввод в оборот или передача клиенту заказа.
export type ImporterOperation = { id: number; kind: 'circulate' | 'handover'; codeCount: number; createdAt: string; items: ShipmentItem[] }

// С чем коды вводят в оборот: декларация на товары (decidedAt — местное время YYYY-MM-DDTHH:MM, packageCode может быть пустым),
// документ соответствия (kind — «Сертификат» или «Декларация») и товары: у каждой строки — хотя бы одна запись, по одной на код
// ТН ВЭД.
export type CirculationDetails = {
  declaration: { number: string; registeredAt: string; customsCode: string; decisionCode: string; decidedAt: string; exportCountry: string; packageCode: string }
  document: { kind: string; number: string; issuedAt: string }
  goods: { fileId: number; sourceRow: number; sizes: string; tnved: string; declarationItem: number; originCountry: string }[]
}

// С чем коды передают клиенту — акт приёма-передачи: ИИН/БИН продавца (импортёра) и покупателей — по одной записи на каждого
// клиента заказов: clientId — кому передать, orderClientId — клиент заказа, чьи строки ему уходят (передают ему самому — поля
// нет); номер и дата (ГГГГ-ММ-ДД) бумажного документа могут быть пустыми.
export type HandoverDetails = { sellerBin: string; operationType: string; paperNumber: string; paperDate: string; buyers: { clientId: number; orderClientId?: number; bin: string }[] }

// Операция из ответа сервера: нет состава (null) — пустой состав.
const operationOf = (item: ImporterOperation): ImporterOperation => ({ ...item, items: item.items ?? [] })

// Как shipmentsApi.send: ошибка проверки — 400; кодов для действия меньше — 409 (short — сколько кодов доступно,
// поле stock); requestKey — ключ повтора. shipmentId — накладная импортёру: берутся только её коды. details — данные
// окна: у ввода в оборот — декларация, у передачи — акт.
const run = (path: string) => (shipmentId: number, items: ShipmentInput[], requestKey?: string, details?: CirculationDetails | HandoverDetails, importer?: number) =>
  request<ImporterOperation>(path + forImporter(importer), { method: 'POST', body: JSON.stringify({ shipmentId, items, requestKey, details }) })
    .then(operationOf, (reason: SendError & { error?: { short?: StockShort[] } }) => {
      if (Array.isArray(reason.error?.short)) reason.short = reason.error.short
      throw reason
    })

// Как shipmentsApi.byKey: 404 — не создана (null); 404 с кодом not_found (старый сервер) и прочие ошибки — бросает.
const byKey = (path: string) => (requestKey: string, importer?: number) => request<ImporterOperation>(`${path}/by-key/${encodeURIComponent(requestKey)}${forImporter(importer)}`)
  .then(operationOf, (reason: Error & { status?: number; error?: { code?: string } }) => {
    if (reason.status === 404 && reason.error?.code !== 'not_found') return null
    throw reason
  })

const CIRCULATE = '/api/marking/importer-stock/circulate'
const HAND_OVER = '/api/marking/importer-stock/hand-over'

// Склад импортёра (коды, принятые от карго), ввод их в оборот и передача введённых клиенту — импортёру; за отключённого
// импортёра importer — администратору.
export const importerStockApi = {
  stock: (importer?: number) => request<{ rows?: ImporterStockRow[] }>(`/api/marking/importer-stock${forImporter(importer)}`).then((body) => body.rows ?? []),
  circulate: run(CIRCULATE),
  circulateByKey: byKey(CIRCULATE),
  handOver: run(HAND_OVER),
  handOverByKey: byKey(HAND_OVER),
}
