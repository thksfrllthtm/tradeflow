import { request } from '@/shared/api/client'

// Строка склада клиента — одна строка заказа (fileId, sourceRow), чьи коды открыты клиенту: stock — кодов на
// складе, sent — отправлено карго и ждёт приёмки, accepted — принято карго. Порядок задаёт сервер.
export type StockRow = { fileId: number; fileName: string; fileCreatedAt: string; sourceRow: number; name: string; article: string; sizes: string; stock: number; sent: number; accepted: number }
export type Cargo = { id: number; name: string }
// sent — ждёт приёмки, accepted — карго принял (коды можно скачать), rejected — отклонил (note — причина, коды вернулись на склад).
// У передачи клиента логистике: sent — пока есть нерешённая строка, accepted — все решены и принята хоть одна, rejected — все отклонены.
export type ShipmentStatus = 'sent' | 'accepted' | 'rejected'
// Позиция передачи: сколько кодов строки заказа (count) ушло карго. Логистика принимает передачу по строкам: status, note
// (причина отказа строки), decidedAt и bySystem (строку отклонила система) — решение по строке; у передач импортёру и операций
// их нет или status пустой — как у всей передачи (itemState). Приняли не всё — status accepted, missing — сколько кодов из
// count не приехало (вернулись отправителю), missingBoxes — коды неприехавших коробок (не известны — пусто), note — причина.
// boxCode — код коробки строки, orderClient — клиент заказа: только в ответе логисту.
export type ShipmentItem = { fileId: number; fileName: string; sourceRow: number; name: string; article: string; sizes: string; count: number; status?: ShipmentStatus | ''; note?: string; decidedAt?: string | null; bySystem?: boolean; missing?: number; missingBoxes?: string[]; boxCode?: string; orderClient?: string }
// Строка передачи для приёмки или отказа по строкам. count — сколько кодов строки видел логист: сервер сверяет при приёмке
// и отклонении (клиент мог дослать или убрать коды); у «Убрать из накладной» не нужен. missingBoxes — при приёмке: коробки
// строки, которые не приехали (не все).
export type ShipmentRowRef = { fileId: number; sourceRow: number; count?: number; missingBoxes?: string[] }
// Коробки ждущей строки передачи и сколько в каждой кодов; boxes пуст — коды коробок не известны.
export type RowBoxes = { fileId: number; sourceRow: number; boxes: { code: string; count: number }[] }
// Ответы правила маркировок по строке заказа — для ввода в оборот: tnved — ячейка «ТН ВЭД по размерам» («36–37: 6403911100;
// 38–41: ?», нет — пусто), document — текст документа соответствия, parts — он же по частям (from — дата выдачи YYYY-MM-DD или
// пусто); документ вписан вручную — parts нет.
export type RowRule = { tnved: string; document: string; parts?: { kind: string; number: string; from: string; to: string } }
// Строки накладной с полями заказа — таблица на странице накладной: fields — столбцы (ключи — как у заказа), cells — непустые
// значения, boxCode — код коробки, photo — превью (data url); нет — пусто; rule — RowRule. Удалённых из заказа строк нет.
export type BillRows = {
  fields: { key: string; title: string }[]
  rows: { fileId: number; sourceRow: number; cells: Record<string, string>; boxCode: string; photo: string; rule?: RowRule }[]
}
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
  // Отправитель менял накладную (дослал или убрал коды); не менял — null, у старого сервера поля нет.
  changedAt?: string | null
  items: ShipmentItem[]
  // Отклонила система, а не карго: карго удалён, отключён или сменил роль.
  rejectedBySystem: boolean
  // Карго удалён: cargoName — сохранённое имя, cargoId = 0.
  cargoDeleted: boolean
  // Без логистики: импортёр передал коды сразу в свою приёмку — номер его накладной там; cargoName — «Без логистики», cargoId = 0.
  // Обычная передача — null, у старого сервера поля нет.
  directId?: number | null
}
// Общее у накладных всех сторон — клиента логисту, логиста импортёру, импортёра клиенту: для «Приёмки» и подробностей.
export type Bill = Pick<Shipment, 'id' | 'status' | 'note' | 'codeCount' | 'createdAt' | 'decidedAt' | 'changedAt' | 'items' | 'rejectedBySystem'>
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

// Ошибка отправки: request() кладёт в ошибку поля тела ответа — тело {"error":{"message","short"}}, список — в reason.error.short.
const withShort = (reason: SendError & { error?: { short?: StockShort[] } }): never => {
  if (Array.isArray(reason.error?.short)) reason.short = reason.error.short
  throw reason
}

// Склад кодов клиента и передачи их карго. Склад — только клиенту, список карго и отправка — ему, а за клиента без входа —
// сотруднику; приёмка, отказ и
// скачивание — только карго; список передач — каждому свои (клиенту отправленные им, карго — адресованные ему).
export const shipmentsApi = {
  stock: () => request<{ rows?: StockRow[] }>('/api/marking/stock').then((body) => body.rows ?? []),
  cargos: () => request<{ cargos?: Cargo[] }>('/api/marking/cargos').then((body) => body.cargos ?? []),
  // Ошибка проверки — 400; на складе меньше кодов, чем просят, — 409 (склад нужно перечитать; short ошибки —
  // сколько кодов есть у строк, которым не хватило). requestKey — ключ повтора: тот же ключ и состав вернут уже
  // созданную передачу (200), а не вторую.
  send: (cargoId: number, items: ShipmentInput[], requestKey?: string) =>
    request<Shipment>('/api/marking/shipments', { method: 'POST', body: JSON.stringify({ cargoId, items, requestKey }) })
      .then(shipmentOf, withShort),
  // Импортёр — без логистики, сразу в свою приёмку: ошибки и ключ повтора — как у send.
  sendDirect: (items: ShipmentInput[], requestKey?: string) =>
    request<Shipment>('/api/marking/shipments', { method: 'POST', body: JSON.stringify({ direct: true, items, requestKey }) })
      .then(shipmentOf, withShort),
  // Дослать коды в свою накладную, пока она ждёт приёмки: ошибки — как у send; накладная уже решена логистом — 409.
  addItems: (id: number, items: ShipmentInput[]) =>
    request<Shipment>(`${shipmentPath(id)}/items`, { method: 'POST', body: JSON.stringify({ items }) }).then(shipmentOf, withShort),
  // Убрать строки из своей накладной, пока логист их не решил (коды вернутся на склад): строка уже решена — 409; убрали
  // последнюю — накладная удалена, сервер отвечает 204 без тела (request() даёт undefined) — null.
  recall: (id: number, rows: ShipmentRowRef[]) =>
    request<Shipment | undefined>(`${shipmentPath(id)}/recall`, { method: 'POST', body: JSON.stringify({ rows }) }).then((body) => body ? shipmentOf(body) : null),
  // Передача по ключу запроса — создана ли она, если ответ на отправку потерялся: 404 — не создана (null; сервер
  // дожидается конца ещё идущей отправки этого клиента). Прочие ошибки — узнать не удалось, бросает; 404 с кодом
  // not_found — тоже: так отвечает старый сервер, у которого нет этого адреса (выкладка, откат). fileId — заказ: нужен
  // сотруднику, отправлявшему за клиента.
  byKey: (requestKey: string, fileId?: number) => request<Shipment>(`/api/marking/shipments/by-key/${encodeURIComponent(requestKey)}${fileId === undefined ? '' : `?fileId=${fileId}`}`)
    .then(shipmentOf, (reason: Error & { status?: number; error?: { code?: string } }) => {
      if (reason.status === 404 && reason.error?.code !== 'not_found') return null
      throw reason
    }),
  // Новые сверху.
  shipments: () => request<{ shipments?: Shipment[] }>('/api/marking/shipments').then((body) => (body.shipments ?? []).map(shipmentOf)),
  // Передачи логистике с кодами одного заказа (в составе — только его строки) — администратору и сотруднику, действующему за клиента.
  fileShipments: (fileId: number) =>
    request<{ shipments?: Shipment[] }>(`/api/marking/files/${fileId}/shipments`).then((body) => (body.shipments ?? []).map(shipmentOf)),
  // rows — какие строки принять; без них — все ждущие. Строка или передача уже решена — 409. У строки есть missingBoxes —
  // нужна причина note, до 500 знаков.
  accept: (id: number, rows?: ShipmentRowRef[], note?: string) =>
    request<Shipment>(`${shipmentPath(id)}/accept`, { method: 'POST', body: rows ? JSON.stringify({ rows, note }) : undefined }).then(shipmentOf),
  // Отменить приёмку строк: они снова ждут решения логиста; коды уже отправлены импортёру — 409.
  undo: (id: number, rows: ShipmentRowRef[]) =>
    request<Shipment>(`${shipmentPath(id)}/undo`, { method: 'POST', body: JSON.stringify({ rows }) }).then(shipmentOf),
  // Коробки ждущих строк передачи — для «Приехало не всё».
  boxes: (id: number) => request<{ rows?: RowBoxes[] }>(`${shipmentPath(id)}/boxes`).then((body) => body.rows ?? []),
  // Причина обязательна, до 500 знаков; rows — как у accept.
  reject: (id: number, note: string, rows?: ShipmentRowRef[]) =>
    request<Shipment>(`${shipmentPath(id)}/reject`, { method: 'POST', body: JSON.stringify(rows ? { note, rows } : { note }) }).then(shipmentOf),
  // Накладная передачи для сверки коробок при приёмке — Excel, адрес для <a href download>; любой статус, владельцу и логисту.
  waybillUrl: (id: number) => `${shipmentPath(id)}/waybill.xlsx`,
}
