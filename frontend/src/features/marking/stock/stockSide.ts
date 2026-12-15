import { paths } from '@/shared/router/router'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { MarkingFile, markingApi } from '../markingApi'
import { Cargo, Shipment, ShipmentInput, ShipmentStatus, shipmentsApi } from '../shipmentsApi'
import { CARGO_STOPS, CLIENT_STOPS, Stops } from './CodePath'
import { SideRow } from './stockModel'
import { Recipient, TO_CARGO, TO_IMPORTER } from './stockSend'

// Сторона «Склада»: чей склад и кому уходят коды. Клиент — свой склад, отправка карго; карго — коды, принятые от
// клиентов, отправка импортёру. Страницы, полоса и окно отправки одни, сторона даёт загрузку, отправку, адреса и
// подписи. Выбор кодов (stockSelection) — один на вкладку: у пользователя одна роль, а значит и одна сторона.

// Заказ на странице файла: имя, дата, столбцы и строки; у карго — ещё клиент.
export type StockOrder = Pick<MarkingFile, 'fileName' | 'createdAt' | 'fields' | 'rows'> & { clientName?: string }

export type StockSide = {
  section: 'markingStock' | 'cargoStock'
  to: Recipient
  stops: Stops
  home: string
  fileHref: (id: number) => string
  transfersHref: (query?: { id?: number; status?: ShipmentStatus }) => string
  search: { label: string; missing: (query: string) => string; hint: string }
  // Склад, передачи (новые сверху) и есть ли заказы — для пустого склада.
  load: () => Promise<{ rows: SideRow[]; shipments: Shipment[]; hasOrders: boolean }>
  // Заказ и весь склад: выбор сверяется со всеми строками.
  loadFile: (fileId: number) => Promise<{ file: StockOrder; rows: SideRow[] }>
  // Получатели: карго или импортёры.
  recipients: () => Promise<Cargo[]>
  send: (to: number, items: ShipmentInput[], requestKey: string) => Promise<Shipment>
  byKey: (requestKey: string) => Promise<Shipment | null>
}

export const clientSide: StockSide = {
  section: 'markingStock',
  to: TO_CARGO,
  stops: CLIENT_STOPS,
  home: paths.markingStock,
  fileHref: paths.markingStockFile,
  transfersHref: paths.markingStockTransfers,
  search: {
    label: 'Найти файл по названию',
    missing: (query) => `Файл «${query}» не найден`,
    hint: 'Проверьте название: оно совпадает с именем Excel-файла, который вы загрузили.',
  },
  // Склад пуст — заказы нужны, чтобы отличить «заказ в работе» от «заказов нет».
  load: () => Promise.all([shipmentsApi.stock(), shipmentsApi.shipments()])
    .then(async ([rows, shipments]) => ({ rows, shipments, hasOrders: rows.length > 0 || (await markingApi.files()).length > 0 })),
  loadFile: (fileId) => Promise.all([markingApi.file(fileId), shipmentsApi.stock()]).then(([file, rows]) => ({ file, rows })),
  recipients: () => shipmentsApi.cargos(),
  send: (to, items, requestKey) => shipmentsApi.send(to, items, requestKey),
  byKey: (requestKey) => shipmentsApi.byKey(requestKey),
}

// Строка склада карго в общем виде: «у карго» — в stock (и для «Передач» карго).
export const cargoRow = (row: CargoStockRow): SideRow => ({ ...row, stock: row.atCargo })
// Передача импортёру в общем виде: получатель (импортёр) — в cargo*, как у передачи клиента.
export const asShipment = (shipment: ImporterShipment): Shipment =>
  ({ ...shipment, clientId: 0, clientName: '', cargoId: shipment.importerId, cargoName: shipment.importerName, cargoDeleted: shipment.importerDeleted })
const cargoStock = () => importerShipmentsApi.stock().then((rows) => rows.map(cargoRow))

export const cargoSide: StockSide = {
  section: 'cargoStock',
  to: TO_IMPORTER,
  stops: CARGO_STOPS,
  home: paths.cargoStock,
  fileHref: paths.cargoStockFile,
  transfersHref: paths.cargoTransfers,
  search: {
    label: 'Найти по файлу или клиенту',
    missing: (query) => `По запросу «${query}» файлов нет`,
    hint: 'Ищите по имени Excel-файла или клиента.',
  },
  // Заказов карго не видит: пустой склад — «примите передачи от клиентов».
  load: () => Promise.all([cargoStock(), importerShipmentsApi.shipments()])
    .then(([rows, shipments]) => ({ rows, shipments: shipments.map(asShipment), hasOrders: false })),
  // Заказ клиента карго не открыт: строки и размеры — со склада, № — по порядку строк на складе.
  loadFile: (fileId) => cargoStock().then((rows) => {
    const mine = rows.filter((row) => row.fileId === fileId)
    return { rows, file: {
      fileName: mine[0]?.fileName ?? '', createdAt: mine[0]?.fileCreatedAt ?? '', clientName: mine[0]?.clientName ?? '',
      fields: [{ key: 'sizes', title: 'Размерный ряд' }],
      rows: mine.map((row) => ({ sourceRow: row.sourceRow, cells: { sizes: { source: row.sizes, value: row.sizes, status: 'ok' } } })),
    } }
  }),
  recipients: () => importerShipmentsApi.importers(),
  send: (to, items, requestKey) => importerShipmentsApi.send(to, items, requestKey).then(asShipment),
  byKey: (requestKey) => importerShipmentsApi.byKey(requestKey).then((found) => found && asShipment(found)),
}
