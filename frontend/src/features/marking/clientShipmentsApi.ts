import { request } from '@/shared/api/client'
import { type ImporterShipment, type MissingRow, forImporter } from './importerShipmentsApi'
import type { BillRows, RowBoxes } from './shipmentsApi'

// Накладная клиенту от импортёра: поля — как у ImporterShipment, только получатель — клиент заказа (undoable — он может отменить приёмку).
export type ClientShipment = Omit<ImporterShipment, 'cargoId' | 'cargoName' | 'cargoDeleted' | 'changedAt' | 'progress'> & {
  clientId: number
  // Клиент удалён: clientName — сохранённое имя.
  clientName: string
  clientDeleted: boolean
  // Накладная логистики, из которой переданы коды, — только отправителю; нет — коды из всех принятых.
  importerShipmentId?: number
}

const shipmentPath = (id: number) => `/api/marking/client-shipments/${id}`

// Накладная из ответа сервера: нет состава (null) или признаков — пустой состав и false.
const shipmentOf = (item: ClientShipment): ClientShipment => ({
  ...item, items: item.items ?? [], rejectedBySystem: item.rejectedBySystem ?? false, importerDeleted: item.importerDeleted ?? false, clientDeleted: item.clientDeleted ?? false,
})

// Накладные импортёра клиенту (создаёт их importerStockApi.handOver). Приёмка, её отмена и отказ — только клиенту, отзыв — только
// импортёру; список — каждому свои (импортёру — отправленные им, клиенту — адресованные ему). Администратору — список и отзыв
// накладных отключённого импортёра importer.
export const clientShipmentsApi = {
  // Новые сверху.
  shipments: (importer?: number) => request<{ shipments?: ClientShipment[] }>(`/api/marking/client-shipments${forImporter(importer)}`).then((body) => (body.shipments ?? []).map(shipmentOf)),
  // Коробки строк ждущей накладной — для «Приехало не всё».
  boxes: (id: number) => request<{ rows?: RowBoxes[] }>(`${shipmentPath(id)}/boxes`).then((body) => body.rows ?? []),
  // Как importerShipmentsApi.rows и photoUrl.
  rows: (id: number) => request<Partial<BillRows>>(`${shipmentPath(id)}/rows`).then((body): BillRows => ({ fields: body.fields ?? [], rows: body.rows ?? [] })),
  photoUrl: (id: number, fileId: number, sourceRow: number) => `${shipmentPath(id)}/photos/${fileId}/${sourceRow}`,
  // Как importerShipmentsApi.accept: count — сколько кодов видит клиент (codeCount), накладная уже решена — 409; missing —
  // что не приехало, тогда причина note обязательна.
  accept: (id: number, count: number, missing?: MissingRow[], note?: string) =>
    request<ClientShipment>(`${shipmentPath(id)}/accept`, { method: 'POST', body: JSON.stringify({ count, missing, note }) }).then(shipmentOf),
  // Отменить приёмку: накладная снова ждёт решения. Нельзя — 409.
  undo: (id: number) => request<ClientShipment>(`${shipmentPath(id)}/undo`, { method: 'POST' }).then(shipmentOf),
  // Причина обязательна; count — как у accept.
  reject: (id: number, note: string, count: number) =>
    request<ClientShipment>(`${shipmentPath(id)}/reject`, { method: 'POST', body: JSON.stringify({ note, count }) }).then(shipmentOf),
  // Импортёр отзывает накладную целиком, коды снова «Введено в оборот»; клиент уже решил — 409.
  recall: (id: number, importer?: number) => request<undefined>(`${shipmentPath(id)}/recall${forImporter(importer)}`, { method: 'POST' }),
}
