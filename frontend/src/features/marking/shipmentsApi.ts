import { request } from '@/shared/api/client'

// Строка склада клиента — одна строка заказа (fileId, sourceRow), чьи коды сотрудник открыл клиенту: stock — кодов на
// складе, sent — отправлено карго и ждёт приёмки, accepted — принято карго. Порядок задаёт сервер.
export type StockRow = { fileId: number; fileName: string; fileCreatedAt: string; sourceRow: number; name: string; article: string; sizes: string; stock: number; sent: number; accepted: number }
export type Cargo = { id: number; name: string }
// sent — ждёт приёмки, accepted — карго принял (коды можно скачать), rejected — отклонил (note — причина, коды вернулись на склад).
// У передачи клиента логистике: sent — пока есть нерешённая строка, accepted — все решены и принята хоть одна, rejected — все отклонены.
export type ShipmentStatus = 'sent' | 'accepted' | 'rejected'
// Позиция передачи: сколько кодов строки заказа (count) ушло карго. Логистика принимает передачу по строкам: status, note
// (причина отказа строки), decidedAt и bySystem (строку отклонила система) — решение по строке; у передач импортёру и операций
// их нет или status пустой — как у всей передачи (itemState).
export type ShipmentItem = { fileId: number; fileName: string; sourceRow: number; name: string; article: string; sizes: string; count: number; status?: ShipmentStatus | ''; note?: string; decidedAt?: string | null; bySystem?: boolean }
// Строка передачи для приёмки или отказа по строкам.
export type ShipmentRowRef = { fileId: number; sourceRow: number }
export type Shipment = {
  id: number
  status: ShipmentStatus
  note: string
  clientId: number
  clientName: string
  cargoId: number
  cargoName: string
  codeCount: number
  createdAt: string
  decidedAt: string | null
  items: ShipmentItem[]
  // Отклонила система, а не карго: карго удалён, отключён или сменил роль.
  rejectedBySystem: boolean
  // Карго удалён: cargoName — сохранённое имя, cargoId = 0.
  cargoDeleted: boolean
}
export type ShipmentInput = { fileId: number; sourceRow: number; count: number }
// Нехватка кодов при отправке (409): сколько кодов у строки сейчас на складе (0 — нет или строки нет).
export type StockShort = { fileId: number; sourceRow: number; stock: number }
// Ошибка отправки: status и message — от request(); short — список нехватки (сервер кладёт его в error.short тела).
export type SendError = Error & { status?: number; short?: StockShort[] }

const shipmentPath = (id: number) => `/api/marking/shipments/${id}`

// Решение по строке передачи; своего статуса нет или он пустой (старый сервер, передача импортёру) — статус, причина и время
// всей передачи. bySystem без поля — как у передачи.
export const itemState = (item: ShipmentItem, shipment: Pick<Shipment, 'status' | 'note' | 'decidedAt' | 'rejectedBySystem'>) => {
  const bySystem = item.bySystem ?? shipment.rejectedBySystem ?? false
  return item.status
    ? { status: item.status, note: item.note ?? '', decidedAt: item.decidedAt ?? null, bySystem }
    : { status: shipment.status, note: shipment.note, decidedAt: shipment.decidedAt, bySystem }
}

// Передача из ответа сервера: нет состава (null) или признаков (старый сервер) — пустой состав и false; решения строк — itemState.
const shipmentOf = (item: Shipment): Shipment => ({
  ...item, items: (item.items ?? []).map((row) => ({ ...row, ...itemState(row, item) })), rejectedBySystem: item.rejectedBySystem ?? false, cargoDeleted: item.cargoDeleted ?? false,
})

// Склад кодов клиента и передачи их карго. Склад, список карго и отправка — только клиенту; приёмка, отказ и
// скачивание — только карго; список передач — каждому свои (клиенту отправленные им, карго — адресованные ему).
export const shipmentsApi = {
  stock: () => request<{ rows?: StockRow[] }>('/api/marking/stock').then((body) => body.rows ?? []),
  cargos: () => request<{ cargos?: Cargo[] }>('/api/marking/cargos').then((body) => body.cargos ?? []),
  // Ошибка проверки — 400; на складе меньше кодов, чем просят, — 409 (склад нужно перечитать; short ошибки —
  // сколько кодов есть у строк, которым не хватило). requestKey — ключ повтора: тот же ключ и состав вернут уже
  // созданную передачу (200), а не вторую.
  send: (cargoId: number, items: ShipmentInput[], requestKey?: string) =>
    request<Shipment>('/api/marking/shipments', { method: 'POST', body: JSON.stringify({ cargoId, items, requestKey }) })
      .then(shipmentOf, (reason: SendError & { error?: { short?: StockShort[] } }) => {
        // request() кладёт в ошибку поля тела ответа: тело — {"error":{"message","short"}}, список — в reason.error.short.
        if (Array.isArray(reason.error?.short)) reason.short = reason.error.short
        throw reason
      }),
  // Передача по ключу запроса — создана ли она, если ответ на отправку потерялся: 404 — не создана (null; сервер
  // дожидается конца ещё идущей отправки этого клиента). Прочие ошибки — узнать не удалось, бросает; 404 с кодом
  // not_found — тоже: так отвечает старый сервер, у которого нет этого адреса (выкладка, откат).
  byKey: (requestKey: string) => request<Shipment>(`/api/marking/shipments/by-key/${encodeURIComponent(requestKey)}`)
    .then(shipmentOf, (reason: Error & { status?: number; error?: { code?: string } }) => {
      if (reason.status === 404 && reason.error?.code !== 'not_found') return null
      throw reason
    }),
  // Новые сверху.
  shipments: () => request<{ shipments?: Shipment[] }>('/api/marking/shipments').then((body) => (body.shipments ?? []).map(shipmentOf)),
  // rows — какие строки принять; без них — все ждущие. Строка или передача уже решена — 409.
  accept: (id: number, rows?: ShipmentRowRef[]) =>
    request<Shipment>(`${shipmentPath(id)}/accept`, { method: 'POST', body: rows ? JSON.stringify({ rows }) : undefined }).then(shipmentOf),
  // Причина обязательна, до 500 знаков; rows — как у accept.
  reject: (id: number, note: string, rows?: ShipmentRowRef[]) =>
    request<Shipment>(`${shipmentPath(id)}/reject`, { method: 'POST', body: JSON.stringify(rows ? { note, rows } : { note }) }).then(shipmentOf),
  // Коды принятой передачи файлом CSV — адрес для <a href download> (cookie того же домена).
  codesUrl: (id: number) => `${shipmentPath(id)}/codes`,
  // Накладная передачи для сверки коробок при приёмке — Excel, адрес для <a href download>; любой статус, владельцу и логисту.
  waybillUrl: (id: number) => `${shipmentPath(id)}/waybill.xlsx`,
}
