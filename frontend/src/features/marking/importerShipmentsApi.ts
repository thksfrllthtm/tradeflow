import { request } from '@/shared/api/client'
import type { BillRows, RowBoxes, SendError, ShipmentInput, ShipmentItem, ShipmentRowRef, ShipmentStatus, StockShort } from './shipmentsApi'

// Последняя передача импортёру вернула коды строки карго, и они всё ещё у него: сколько (count), какие коробки не приехали
// (boxes; пусто или null — не известны), причина; bySystem — вернула система, а не импортёр; importerName — кто вернул (у
// старого сервера поля нет).
export type ReturnedCodes = { boxes: string[] | null; count: number; note: string; bySystem: boolean; at: string; importerName?: string }
// Строка склада карго — одна строка заказа (fileId, sourceRow) клиента clientName с кодами в принятых карго передачах:
// atCargo — кодов у карго, sent — отправлено импортёру и ждёт приёмки, accepted — принято импортёром; sentTo и acceptedBy —
// имена этих импортёров, sentBills и acceptedBills — номера этих накладных импортёру через «, »; circulated — из accepted введено в оборот (и переданные клиенту), handed — из circulated у клиента;
// sentAt — когда отправлены импортёру коды, что ждут его или приняты им (последняя отправка), sentSince — с какого времени
// ждут коды sent (самая ранняя ещё не принятая), acceptedAt — когда он принял, circulatedAt и handedAt — когда введены в
// оборот и оказались у клиента. У старого сервера необязательных полей нет: 0 и нет даты. Порядок
// задаёт сервер.
export type CargoStockRow = { fileId: number; fileName: string; fileCreatedAt: string; clientName: string; sourceRow: number; name: string; article: string; sizes: string; atCargo: number; sent: number; accepted: number; sentTo?: string; acceptedBy?: string; sentBills?: string; acceptedBills?: string; circulated?: number; handed?: number; sentAt?: string; sentSince?: string; acceptedAt?: string; circulatedAt?: string; handedAt?: string; returned?: ReturnedCodes }
export type Importer = { id: number; name: string }
// Строка передачи, приехавшая не вся: boxes — неприехавшие коробки, пусто — не приехала вся строка.
export type MissingRow = { fileId: number; sourceRow: number; boxes: string[] }
// Где сейчас принятые коды этой накладной по строке заказа: accepted — у импортёра, не в обороте; circulated — в обороте, клиенту
// не переданы; clientWaiting — переданы и ждут приёмки клиентом; handed — у клиента. clientName — клиент заказа (не указан —
// пусто), clientAccepts — есть кому принять (нет — переданные коды сразу «У клиента»), returned — что вернул клиент, пока эти
// коды не переданы снова. clientId — клиент заказа (не указан — 0), clientBin — его ИИН/БИН из последнего акта этого импортёра
// (нет — пусто); recipient — имена клиентов, которым коды строки реально ушли по накладным (ещё не ушли — пусто).
// circulatedAt — последний ввод кодов строки в оборот, circulatedSince — с какого времени коды circulated ждут передачи клиенту
// (самый ранний ввод среди ещё не переданных), waitingSince — с какого времени коды clientWaiting ждут клиента (самая ранняя из
// ещё не принятых им накладных), handedAt — когда коды handed оказались у клиента (самая поздняя дата); нет таких кодов — нет и
// даты. У старого сервера необязательных полей нет.
export type BillProgress = { fileId: number; sourceRow: number; accepted: number; circulated: number; clientWaiting: number; handed: number; clientName: string; clientAccepts: boolean; returned: ReturnedCodes | null; clientId?: number; clientBin?: string; recipient?: string; circulatedAt?: string; circulatedSince?: string; waitingSince?: string; handedAt?: string }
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
  // Только импортёру: его ИИН/БИН из его последнего акта передачи; ещё не передавал и у старого сервера — поля нет.
  importerBin?: string
  // Клиенты заказов накладной через «, » без повторов — известны и до приёмки; не указаны — пусто, у старого сервера поля нет.
  clientName?: string
  codeCount: number
  createdAt: string
  decidedAt: string | null
  // Логист менял передачу (вернул себе часть кодов); не менял — null, у старого сервера поля нет.
  changedAt?: string | null
  // Импортёр может отменить приёмку (undo); логисту и у старого сервера поля нет.
  undoable?: boolean
  // Без логистики: импортёр передал коды себе сам; отмена (undo) возвращает их в заказ, накладной больше нет.
  direct?: boolean
  // Только импортёру: ход принятой накладной (не принята — пусто); логисту и у старого сервера поля нет.
  progress?: BillProgress[] | null
  items: ShipmentItem[]
}

// Чьи данные: администратор действует за отключённого импортёра (importer — его id); сам импортёр — без параметра.
export const forImporter = (importer?: number) => importer ? `?importer=${importer}` : ''

const shipmentPath = (id: number) => `/api/marking/importer-shipments/${id}`

// Передача из ответа сервера: нет состава (null) или признаков — пустой состав и false.
const shipmentOf = (item: ImporterShipment): ImporterShipment => ({
  ...item, items: item.items ?? [], rejectedBySystem: item.rejectedBySystem ?? false, cargoDeleted: item.cargoDeleted ?? false, importerDeleted: item.importerDeleted ?? false,
})

// Склад карго и передачи его кодов импортёру. Склад, список импортёров и отправка — только карго; приёмка и отказ —
// только импортёру; список передач — каждому свои (карго — отправленные им, импортёру — адресованные ему). Администратору —
// список, строки и фото отключённого импортёра importer.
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
  shipments: (importer?: number) => request<{ shipments?: ImporterShipment[] }>(`/api/marking/importer-shipments${forImporter(importer)}`).then((body) => (body.shipments ?? []).map(shipmentOf)),
  // Карго возвращает себе коды строк, которые ещё ждут импортёра; импортёр уже решил — 409.
  recall: (rows: ShipmentRowRef[]) => request<undefined>('/api/marking/importer-shipments/recall', { method: 'POST', body: JSON.stringify({ rows }) }),
  // Коробки строк ждущей передачи — для «Приехало не всё».
  boxes: (id: number) => request<{ rows?: RowBoxes[] }>(`${shipmentPath(id)}/boxes`).then((body) => body.rows ?? []),
  // Строки передачи с полями заказа, кодами коробок и превью фото; photoUrl — фото строки целиком, адрес для <img>.
  rows: (id: number, importer?: number) => request<Partial<BillRows>>(`${shipmentPath(id)}/rows${forImporter(importer)}`).then((body): BillRows => ({ fields: body.fields ?? [], rows: body.rows ?? [] })),
  photoUrl: (id: number, fileId: number, sourceRow: number, importer?: number) => `${shipmentPath(id)}/photos/${fileId}/${sourceRow}${forImporter(importer)}`,
  // count — сколько кодов в передаче видит импортёр (codeCount): карго успел изменить её или она уже решена — 409.
  // missing — что не приехало, тогда причина note обязательна.
  accept: (id: number, count: number, missing?: MissingRow[], note?: string) =>
    request<ImporterShipment>(`${shipmentPath(id)}/accept`, { method: 'POST', body: JSON.stringify({ count, missing, note }) }).then(shipmentOf),
  // Отменить приёмку: передача снова ждёт решения; без логистики — удалена (204 без тела), null. Нельзя (коды введены в оборот, принята с недостачей, логист удалён) — 409.
  undo: (id: number) => request<ImporterShipment | undefined>(`${shipmentPath(id)}/undo`, { method: 'POST' }).then((body) => body ? shipmentOf(body) : null),
  // Причина обязательна; count — как у accept.
  reject: (id: number, note: string, count: number) =>
    request<ImporterShipment>(`${shipmentPath(id)}/reject`, { method: 'POST', body: JSON.stringify({ note, count }) }).then(shipmentOf),
}
