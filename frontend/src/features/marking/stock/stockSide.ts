import { paths } from '@/shared/router/router'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { ImporterOperation, ImporterStockRow, importerStockApi } from '../importerStockApi'
import { MarkingFile, markingApi } from '../markingApi'
import { Cargo, Shipment, ShipmentInput, ShipmentStatus, shipmentsApi } from '../shipmentsApi'
import { CARGO_STOPS, CIRCULATE_STOPS, CLIENT_STOPS, HANDOVER_STOPS, Stops } from './CodePath'
import { SideRow } from './stockModel'
import { ON_STOCK_ONLY } from './stockSelection'
import { Recipient, TO_CARGO, TO_IMPORTER, circulatedText, handedText } from './stockSend'

// Сторона «Склада»: чей склад и что делается с выбранными кодами. Клиент — свой склад, отправка карго; карго — коды,
// принятые от клиентов, отправка импортёру; импортёр — две страницы, как листы m-ark: «Ввод в оборот» (коды, принятые
// от карго) и «Передача клиенту» (введённые в оборот — клиенту их заказа). Страницы, полоса и окно отправки одни,
// сторона даёт загрузку, действие, адреса и подписи. Выбор кодов (stockSelection) — свой у каждой стороны (у
// импортёра их две).

// Заказ на странице файла: имя, дата, столбцы и строки; у карго и импортёра — ещё клиент.
export type StockOrder = Pick<MarkingFile, 'fileName' | 'createdAt' | 'fields' | 'rows'> & { clientName?: string }

// Подписи действия: verb — кнопки и окно («Отправить 40 кодов»), busy — кнопка во время запроса, ask — подсказка
// последнего шага полосы, ready и done — группы файлов «Склада» (заголовок и имя таблицы), column и none — столбец
// действия на странице файла и строка без доступных кодов, warn — предупреждение в окне. result — итог действия без
// получателя (rows — склад); нет — итог передачи получателю (sendResult).
// network и unchecked — ошибки в окне: ответ на запрос потерян и не удалось проверить прошлый запрос; short —
// заголовок окна «кодов меньше, чем выбрано»; only — ошибка поля «больше доступного»; checkAll — «отметить все» на
// странице файла; emptyFile — файл без строк для этой страницы и ссылка назад.
export type StockAct = {
  verb: string
  busy: string
  ask: string
  ready: [string, string]
  done: [string, string]
  column: string
  none: string
  warn: string
  result?: (operation: Shipment, rows: SideRow[]) => string
  network: string
  unchecked: string
  short: string
  only: (left: string) => string
  checkAll: string
  emptyFile: [string, string]
}

export type StockSide = {
  section: 'markingStock' | 'cargoStock' | 'importerStock' | 'importerHandover'
  // Заголовок страницы (и ссылки назад со страницы файла) и подзаголовок.
  title: string
  subtitle: string
  // Получатель, которого выбирают в полосе отправки, и список получателей — оба или ни одного. Нет — получателя не
  // выбирают (ввод в оборот, передача клиенту заказа): в полосе нет шага «кому», в окне — имени получателя.
  to?: Recipient
  recipients?: () => Promise<Cargo[]>
  act: StockAct
  stops: Stops
  home: string
  fileHref: (id: number) => string
  // История передач; нет — без колонки «Передачи» на «Складе» и ссылки на передачу в итоге.
  transfersHref?: (query?: { id?: number; status?: ShipmentStatus }) => string
  search: { label: string; missing: (query: string) => string; hint: string }
  // Пустой склад: что сказать и куда перейти; нет — как у клиента (заказ в работе или загрузить заказ).
  empty?: { title: string; text: string; href: string; link: string }
  // Кому уходят коды — клиентам заказов: в окне видно, каким, если их несколько.
  toClients?: boolean
  // Какие строки склада показаны в списке файлов и в таблице файла; итоги пути и число строк — по всем. Нет — все.
  listed?: (row: SideRow) => boolean
  // Склад, передачи (новые сверху) и есть ли заказы — для пустого склада.
  load: () => Promise<{ rows: SideRow[]; shipments: Shipment[]; hasOrders: boolean }>
  // Заказ и весь склад: выбор сверяется со всеми строками.
  loadFile: (fileId: number) => Promise<{ file: StockOrder; rows: SideRow[] }>
  // to — id получателя; без получателя — 0.
  send: (to: number, items: ShipmentInput[], requestKey: string) => Promise<Shipment>
  byKey: (requestKey: string) => Promise<Shipment | null>
}

// Отправка получателю: подписи одни у клиента и карго.
const sendAct = (to: Recipient): StockAct => ({
  verb: 'Отправить',
  busy: 'Отправляем…',
  ask: 'Отправьте',
  ready: ['Можно отправить', 'Файлы, которые можно отправить'],
  done: ['Отправлено полностью', 'Файлы, отправленные полностью'],
  column: 'Отправить',
  none: 'нет на складе',
  warn: `Отменить передачу после отправки нельзя. Если ${to.nom.toLowerCase()} отклонит её, коды вернутся на склад.`,
  network: 'Не удалось отправить. Проверьте список передач и попробуйте снова.',
  unchecked: 'Не удалось проверить, создана ли прошлая передача. Проверьте связь и попробуйте снова.',
  short: 'На складе меньше кодов, чем вы отправляете',
  only: ON_STOCK_ONLY,
  checkAll: 'Отметить все строки на складе',
  emptyFile: ['В этом файле нет маркировок на складе.', 'Вернуться на склад'],
})

export const clientSide: StockSide = {
  section: 'markingStock',
  title: 'Склад',
  subtitle: `Коды маркировки, которые готовы к передаче ${TO_CARGO.dat}`,
  to: TO_CARGO,
  recipients: () => shipmentsApi.cargos(),
  act: sendAct(TO_CARGO),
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
  // Склад клиента: клиент заказа — он сам, в шапке файла его имени нет.
  loadFile: (fileId) => Promise.all([markingApi.file(fileId), shipmentsApi.stock()]).then(([file, rows]) => ({ file: { ...file, clientName: '' }, rows })),
  send: (to, items, requestKey) => shipmentsApi.send(to, items, requestKey),
  byKey: (requestKey) => shipmentsApi.byKey(requestKey),
}

// Заказ клиента карго и импортёру не открыт: строки и размеры — со склада, № — по порядку строк на складе.
function fileOf(rows: SideRow[], fileId: number) {
  const mine = rows.filter((row) => row.fileId === fileId)
  return { rows, file: {
    fileName: mine[0]?.fileName ?? '', createdAt: mine[0]?.fileCreatedAt ?? '', clientName: mine[0]?.clientName ?? '',
    fields: [{ key: 'sizes', title: 'Размерный ряд' }],
    rows: mine.map((row) => ({ sourceRow: row.sourceRow, cells: { sizes: { source: row.sizes, value: row.sizes, status: 'ok' as const } } })),
  } }
}

// Строка склада карго в общем виде: «у карго» — в stock (и для «Передач» карго).
export const cargoRow = (row: CargoStockRow): SideRow => ({ ...row, stock: row.atCargo })
// Передача импортёру в общем виде: получатель (импортёр) — в cargo*, как у передачи клиента.
export const asShipment = (shipment: ImporterShipment): Shipment =>
  ({ ...shipment, clientId: 0, clientName: '', cargoId: shipment.importerId, cargoName: shipment.importerName, cargoDeleted: shipment.importerDeleted })
const cargoStock = () => importerShipmentsApi.stock().then((rows) => rows.map(cargoRow))

export const cargoSide: StockSide = {
  section: 'cargoStock',
  title: 'Склад',
  subtitle: `Коды маркировки, которые готовы к передаче ${TO_IMPORTER.dat}`,
  to: TO_IMPORTER,
  recipients: () => importerShipmentsApi.importers(),
  act: sendAct(TO_IMPORTER),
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
  empty: { title: 'Кодов пока нет', text: 'Примите передачи клиентов в разделе «От клиентов»', href: paths.markingShipments, link: 'Открыть «От клиентов»' },
  load: () => Promise.all([cargoStock(), importerShipmentsApi.shipments()])
    .then(([rows, shipments]) => ({ rows, shipments: shipments.map(asShipment), hasOrders: false })),
  loadFile: (fileId) => cargoStock().then((rows) => fileOf(rows, fileId)),
  send: (to, items, requestKey) => importerShipmentsApi.send(to, items, requestKey).then(asShipment),
  byKey: (requestKey) => importerShipmentsApi.byKey(requestKey).then((found) => found && asShipment(found)),
}

// Операция импортёра в виде передачи: решать её некому — сразу «принята», получателя нет.
const asDone = (operation: ImporterOperation): Shipment => ({
  id: operation.id, status: 'accepted', note: '', clientId: 0, clientName: '', cargoId: 0, cargoName: '', codeCount: operation.codeCount,
  createdAt: operation.createdAt, decidedAt: operation.createdAt, items: operation.items, rejectedBySystem: false, cargoDeleted: false,
})

// Склад импортёра для страницы: доступно для действия — в stock, остальное — в sent и accepted по остановкам пути
// (CIRCULATE_STOPS, HANDOVER_STOPS). «Передача клиенту» показывает только строки с кодами в обороте или переданными
// (handoverSide.listed), итоги — по всему складу, как на «Вводе в оборот».
const circulateRow = (row: ImporterStockRow): SideRow => ({ ...row, stock: row.accepted, sent: row.circulated, accepted: row.handed })
const handoverRow = (row: ImporterStockRow): SideRow => ({ ...row, stock: row.circulated, sent: row.accepted, accepted: row.handed })
const circulateStock = () => importerStockApi.stock().then((rows) => rows.map(circulateRow))
const handoverStock = () => importerStockApi.stock().then((rows) => rows.map(handoverRow))

export const circulateSide: StockSide = {
  section: 'importerStock',
  title: 'Ввод в оборот',
  subtitle: 'Коды маркировки, принятые от логистики, которые можно ввести в оборот',
  act: {
    verb: 'Ввести в оборот',
    busy: 'Вводим в оборот…',
    ask: 'Введите в оборот',
    ready: ['Можно ввести в оборот', 'Файлы, которые можно ввести в оборот'],
    done: ['Введено в оборот полностью', 'Файлы, введённые в оборот полностью'],
    column: 'В оборот',
    none: 'всё в обороте',
    warn: 'Отменить ввод в оборот нельзя.',
    network: 'Не удалось ввести в оборот. Проверьте связь и попробуйте снова.',
    unchecked: 'Не удалось проверить, прошёл ли прошлый ввод в оборот. Проверьте связь и попробуйте снова.',
    short: 'Кодов не в обороте меньше, чем вы выбрали',
    only: (left) => `У вас только ${left} не в обороте`,
    checkAll: 'Отметить все строки',
    emptyFile: ['В этом файле нет кодов для ввода в оборот.', 'Вернуться к списку'],
    result: (operation) => circulatedText(operation.codeCount),
  },
  stops: CIRCULATE_STOPS,
  home: paths.importerStock,
  fileHref: paths.importerStockFile,
  search: cargoSide.search,
  empty: { title: 'Кодов пока нет', text: 'Примите передачи логистики в разделе «От логистики»', href: paths.importerShipments(), link: 'Открыть «От логистики»' },
  load: () => circulateStock().then((rows) => ({ rows, shipments: [], hasOrders: false })),
  loadFile: (fileId) => circulateStock().then((rows) => fileOf(rows, fileId)),
  send: (_, items, requestKey) => importerStockApi.circulate(items, requestKey).then(asDone),
  byKey: (requestKey) => importerStockApi.circulateByKey(requestKey).then((found) => found && asDone(found)),
}

export const handoverSide: StockSide = {
  section: 'importerHandover',
  title: 'Передача клиенту',
  subtitle: 'Коды маркировки в обороте, которые можно передать клиенту заказа',
  act: {
    verb: 'Передать клиенту',
    busy: 'Передаём…',
    ask: 'Передайте клиенту',
    ready: ['Можно передать', 'Файлы, которые можно передать'],
    done: ['Передано клиенту', 'Файлы, переданные клиенту'],
    column: 'Передать',
    none: 'нет в обороте',
    warn: 'Отменить передачу нельзя: коды сразу переходят клиенту.',
    network: 'Не удалось передать клиенту. Проверьте связь и попробуйте снова.',
    unchecked: 'Не удалось проверить, прошла ли прошлая передача клиенту. Проверьте связь и попробуйте снова.',
    short: 'В обороте меньше кодов, чем вы выбрали',
    only: (left) => `В обороте только ${left}`,
    checkAll: 'Отметить все строки',
    emptyFile: ['В этом файле нет кодов в обороте.', 'Вернуться к списку'],
    // Клиентов — по заказам операции на складе.
    result: (operation, rows) => {
      const clients = new Map(rows.map((row) => [row.fileId, row.clientName]))
      return handedText(operation.codeCount, new Set(operation.items.map((item) => clients.get(item.fileId))).size)
    },
  },
  stops: HANDOVER_STOPS,
  home: paths.importerHandover,
  fileHref: paths.importerHandoverFile,
  search: cargoSide.search,
  empty: { title: 'Нет кодов в обороте', text: 'Введите коды в оборот в разделе «Ввод в оборот»', href: paths.importerStock, link: 'Открыть «Ввод в оборот»' },
  toClients: true,
  listed: (row) => row.stock + row.accepted > 0,
  load: () => handoverStock().then((rows) => ({ rows, shipments: [], hasOrders: false })),
  loadFile: (fileId) => handoverStock().then((rows) => fileOf(rows, fileId)),
  send: (_, items, requestKey) => importerStockApi.handOver(items, requestKey).then(asDone),
  byKey: (requestKey) => importerStockApi.handOverByKey(requestKey).then((found) => found && asDone(found)),
}
