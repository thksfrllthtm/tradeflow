import { paths } from '@/shared/router/router'
import { ClientShipment, clientShipmentsApi } from '../clientShipmentsApi'
import { ImporterOperation, ImporterStockRow, importerStockApi } from '../importerStockApi'
import { MarkingFile } from '../markingApi'
import { Shipment, ShipmentInput } from '../shipmentsApi'
import { CIRCULATE_STOPS, HANDOVER_STOPS, Stops } from './CodePath'
import { SideRow } from './stockModel'
import { circulatedText, handedText } from './stockSend'

// Сторона «Склада»: чей склад и что делается с выбранными кодами. Импортёр — две страницы, как листы m-ark:
// «Ввод в оборот» (коды, принятые от карго) и «Передача клиенту» (введённые в оборот — клиенту их заказа). Страницы,
// полоса и окно отправки одни, сторона даёт загрузку, действие, адреса и подписи. Выбор кодов (stockSelection) — свой
// у каждой стороны.

// Заказ на странице файла: имя, дата, столбцы и строки; у импортёра — ещё клиент.
export type StockOrder = Pick<MarkingFile, 'fileName' | 'createdAt' | 'fields' | 'rows'> & { clientName?: string }

// Подписи действия: verb — кнопки и окно («Ввести в оборот 40 кодов»), busy — кнопка во время запроса, ask — подсказка
// последнего шага полосы, ready, waiting (нет — такой группы не бывает) и done — группы файлов «Склада» (заголовок и имя таблицы), column и none — столбец
// действия на странице файла и строка без доступных кодов, warn — предупреждение в окне, result — итог действия
// (rows — склад).
// network и unchecked — ошибки в окне: ответ на запрос потерян и не удалось проверить прошлый запрос; short —
// заголовок окна «кодов меньше, чем выбрано»; only — ошибка поля «больше доступного»; checkAll — «отметить все» на
// странице файла; emptyFile — файл без строк для этой страницы и ссылка назад.
export type StockAct = {
  verb: string
  busy: string
  ask: string
  ready: [string, string]
  waiting?: [string, string]
  done: [string, string]
  column: string
  none: string
  warn: string
  result: (operation: Shipment, rows: SideRow[]) => string
  network: string
  unchecked: string
  short: string
  only: (left: string) => string
  checkAll: string
  emptyFile: [string, string]
}

export type StockSide = {
  section: 'importerStock' | 'importerHandover'
  // Заголовок страницы (и ссылки назад со страницы файла) и подзаголовок.
  title: string
  subtitle: string
  act: StockAct
  stops: Stops
  home: string
  fileHref: (id: number) => string
  search: { label: string; missing: (query: string) => string; hint: string }
  // Пустой склад: что сказать и куда перейти.
  empty: { title: string; text: string; href: string; link: string }
  // Кому уходят коды — клиентам заказов: в окне видно, каким, если их несколько.
  toClients?: boolean
  // Какие строки склада показаны в списке файлов и в таблице файла; итоги пути и число строк — по всем. Нет — все.
  listed?: (row: SideRow) => boolean
  // waiting — накладные, которые ждут приёмки получателем; recall — отозвать такую накладную целиком.
  load: () => Promise<{ rows: SideRow[]; waiting?: ClientShipment[] }>
  recall?: (id: number) => Promise<unknown>
  // Заказ и весь склад: выбор сверяется со всеми строками.
  loadFile: (fileId: number) => Promise<{ file: StockOrder; rows: SideRow[] }>
  send: (items: ShipmentInput[], requestKey: string) => Promise<Shipment>
  byKey: (requestKey: string) => Promise<Shipment | null>
}

// Заказ клиента импортёру не открыт: строки и размеры — со склада, № — по порядку строк на складе.
function fileOf(rows: SideRow[], fileId: number) {
  const mine = rows.filter((row) => row.fileId === fileId)
  return { rows, file: {
    fileName: mine[0]?.fileName ?? '', createdAt: mine[0]?.fileCreatedAt ?? '', clientName: mine[0]?.clientName ?? '',
    fields: [{ key: 'sizes', title: 'Размерный ряд' }],
    rows: mine.map((row) => ({ sourceRow: row.sourceRow, cells: { sizes: { source: row.sizes, value: row.sizes, status: 'ok' as const } } })),
  } }
}

// Поиск на страницах импортёра — по файлу и клиенту заказа.
const SEARCH: StockSide['search'] = {
  label: 'Найти по файлу или клиенту',
  missing: (query) => `По запросу «${query}» файлов нет`,
  hint: 'Ищите по имени Excel-файла или клиента.',
}

// Операция импортёра в виде передачи: решать её некому — сразу «принята», получателя нет.
const asDone = (operation: ImporterOperation): Shipment => ({
  id: operation.id, status: 'accepted', note: '', clientId: 0, clientName: '', cargoId: 0, cargoName: '', codeCount: operation.codeCount,
  createdAt: operation.createdAt, decidedAt: operation.createdAt, items: operation.items, rejectedBySystem: false, cargoDeleted: false,
})

// Склад импортёра для страницы: доступно для действия — в stock, остальное — в sent и accepted по остановкам пути
// (CIRCULATE_STOPS, HANDOVER_STOPS). «Передача клиенту» показывает только строки с кодами в обороте или переданными
// (handoverSide.listed), итоги — по всему складу, как на «Вводе в оборот». Коды, которые ждут приёмки клиентом, на
// «Вводе в оборот» — среди введённых (возврат клиентом там не виден), на «Передаче клиенту» — отдельно (waiting).
const circulateRow = (row: ImporterStockRow): SideRow => ({ ...row, stock: row.accepted, sent: row.circulated + (row.clientWaiting ?? 0), accepted: row.handed, returned: null })
const handoverRow = (row: ImporterStockRow): SideRow => ({ ...row, stock: row.circulated, sent: row.accepted, accepted: row.handed, waiting: row.clientWaiting })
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
  search: SEARCH,
  empty: { title: 'Кодов пока нет', text: 'Примите передачи логистики в разделе «Приёмка»', href: paths.importerShipments(), link: 'Открыть «Приёмку»' },
  load: () => circulateStock().then((rows) => ({ rows })),
  loadFile: (fileId) => circulateStock().then((rows) => fileOf(rows, fileId)),
  send: (items, requestKey) => importerStockApi.circulate(items, requestKey).then(asDone),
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
    waiting: ['Переданы, ждут приёмки', 'Файлы, которые ждут приёмки клиентом'],
    done: ['У клиента', 'Файлы, переданные клиенту'],
    column: 'Передать',
    none: 'нет в обороте',
    warn: 'Пока клиент не принял накладную, её можно отозвать. Если в заказе нет клиента, коды сразу перейдут в «У клиента» — отменить это нельзя.',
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
  search: SEARCH,
  empty: { title: 'Нет кодов в обороте', text: 'Введите коды в оборот в разделе «Ввод в оборот»', href: paths.importerStock, link: 'Открыть «Ввод в оборот»' },
  toClients: true,
  listed: (row) => row.stock + row.accepted + (row.waiting ?? 0) > 0,
  load: () => Promise.all([handoverStock(), clientShipmentsApi.shipments()])
    .then(([rows, shipments]) => ({ rows, waiting: shipments.filter((shipment) => shipment.status === 'sent') })),
  recall: (id) => clientShipmentsApi.recall(id),
  loadFile: (fileId) => handoverStock().then((rows) => fileOf(rows, fileId)),
  send: (items, requestKey) => importerStockApi.handOver(items, requestKey).then(asDone),
  byKey: (requestKey) => importerStockApi.handOverByKey(requestKey).then((found) => found && asDone(found)),
}
