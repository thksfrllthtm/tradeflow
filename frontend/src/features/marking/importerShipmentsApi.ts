import { request } from '@/shared/api/client'
import type { SendError, ShipmentInput, ShipmentItem, ShipmentStatus, StockShort } from './shipmentsApi'

// Строка склада карго — одна строка заказа (fileId, sourceRow) клиента clientName с кодами в принятых карго передачах:
// atCargo — кодов у карго, sent — отправлено импортёру и ждёт приёмки, accepted — принято импортёром. Порядок задаёт сервер.
export type CargoStockRow = { fileId: number; fileName: string; fileCreatedAt: string; clientName: string; sourceRow: number; name: string; article: string; sizes: string; atCargo: number; sent: number; accepted: number }
export type Importer = { id: number; name: string }
export type ImporterShipment = {
  id: number
  status: ShipmentStatus
  note: string
  // Отклонила система, а не импортёр: импортёр удалён, отключён или сменил роль.
  rejectedBySystem: boolean
  cargoId: number
  // Карго удалён: cargoName — сохранённое имя.
  cargoName: string
  cargoDeleted: boolean
  importerId: number
  // Импортёр удалён: importerName — сохранённое имя.
  importerName: string
  importerDeleted: boolean
  codeCount: number
  createdAt: string
  decidedAt: string | null
  items: ShipmentItem[]
}

const shipmentPath = (id: number) => `/api/marking/importer-shipments/${id}`

// Передача из ответа сервера: нет состава (null) или признаков — пустой состав и false.
const shipmentOf = (item: ImporterShipment): ImporterShipment => ({
  ...item, items: item.items ?? [], rejectedBySystem: item.rejectedBySystem ?? false, cargoDeleted: item.cargoDeleted ?? false, importerDeleted: item.importerDeleted ?? false,
})

// Склад карго и передачи его кодов импортёру. Склад, список импортёров и отправка — только карго; приёмка и отказ —
// только импортёру; список передач — каждому свои (карго — отправленные им, импортёру — адресованные ему).
export const importerShipmentsApi = {
  stock: () => request<{ rows?: CargoStockRow[] }>('/api/marking/cargo-stock').then((body) => body.rows ?? []),
  importers: () => request<{ importers?: Importer[] }>('/api/marking/importers').then((body) => body.importers ?? []),
  // Как shipmentsApi.send: ошибка проверки — 400; кодов у карго меньше — 409 (short — сколько кодов у карго есть,
  // поле stock); requestKey — ключ повтора.
  send: (importerId: number, items: ShipmentInput[], requestKey?: string) =>
    request<ImporterShipment>('/api/marking/importer-shipments', { method: 'POST', body: JSON.stringify({ importerId, items, requestKey }) })
      .then(shipmentOf, (reason: SendError & { error?: { short?: StockShort[] } }) => {
        if (Array.isArray(reason.error?.short)) reason.short = reason.error.short
        throw reason
      }),
  // Как shipmentsApi.byKey: 404 — не создана (null); 404 с кодом not_found (старый сервер) и прочие ошибки — бросает.
  byKey: (requestKey: string) => request<ImporterShipment>(`/api/marking/importer-shipments/by-key/${encodeURIComponent(requestKey)}`)
    .then(shipmentOf, (reason: Error & { status?: number; error?: { code?: string } }) => {
      if (reason.status === 404 && reason.error?.code !== 'not_found') return null
      throw reason
    }),
  // Новые сверху.
  shipments: () => request<{ shipments?: ImporterShipment[] }>('/api/marking/importer-shipments').then((body) => (body.shipments ?? []).map(shipmentOf)),
  // Уже решена — 409.
  accept: (id: number) => request<ImporterShipment>(`${shipmentPath(id)}/accept`, { method: 'POST' }).then(shipmentOf),
  // Причина обязательна.
  reject: (id: number, note: string) => request<ImporterShipment>(`${shipmentPath(id)}/reject`, { method: 'POST', body: JSON.stringify({ note }) }).then(shipmentOf),
}
