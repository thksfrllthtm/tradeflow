import { plural } from '@/shared/lib/plural'
import { paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import type { CargoStockRow } from './importerShipmentsApi'
import { MarkingFile, MarkingFileSummary, MarkingRow } from './markingApi'
import { rowMatches } from './markingGroups'
import { Shipment, itemState } from './shipmentsApi'

// Список заказов маркировок: десять этапов, статус, внимание, шаги зрителя («Ваш ход») и поиск — без React.

type Order = Pick<MarkingFileSummary, 'rows' | 'ready' | 'waiting' | 'sent' | 'processing' | 'received' | 'rejected' | 'returnedAt' | 'applied' | 'shipped' | 'direct' | 'accepted' | 'importer' | 'circulated' | 'handed' | 'parsing'>

// Названия этапов — заголовки колонок и начало подсказок.
export const STAGE_TITLES = ['Создано заявок', 'Модерировано', 'Коды создаются', 'Коды получены', 'Коды нанесены', 'Отправлено логистике', 'Принято логистикой', 'У импортёра', 'Введено в оборот', 'У клиента']

// Пока ИИ подбирает значения в заказе (parsing), список и страница заказа перечитываются (load): следующий запрос — через 4
// секунды после ответа или ошибки прежнего, два сразу не идут. Возвращает отмену.
export function pollParsing(load: () => Promise<unknown>): () => void {
  let timer = 0, stopped = false
  const wait = () => { timer = window.setTimeout(() => void load().finally(() => { if (!stopped) wait() }), 4000) }
  wait()
  return () => { stopped = true; window.clearTimeout(timer) }
}

export type OrderStage = { done: number; total: number }
export type OrderStatus = 'action' | 'done' | 'moderation' | 'work'

export const stageDone = (stage: OrderStage) => stage.total > 0 && stage.done >= stage.total

// Десять этапов «сделано/всего строк»; сделанное ограничено числом строк (рассинхрон не переполняет полоску).
// «Модерировано» — строки на обработке, с кодами и отклонённые (отклонённая модерацию прошла, с отказом);
// «Коды создаются» — накопительно, как остальные: на обработке и уже с кодами (с 2026-12-18; раньше — только на обработке); «Коды нанесены» — строки, коды которых
// владелец отметил нанесёнными (applied). Этапы 6–10 — строки, все коды которых в передачах логистике, приняты логистикой, приняты импортёром,
// введены в оборот, переданы клиенту. Строки, ушедшие импортёру напрямую (direct), в этапы логистики (6 и 7) не входят.
export function orderStages(item: Order): OrderStage[] {
  return [item.ready, item.processing + item.received + item.rejected, item.processing + item.received, item.received, item.applied, item.shipped - item.direct, item.accepted - item.direct, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Логистике (cargo) — четыре этапа по её строкам: принято ею, у импортёра, введено в оборот, у клиента.
export const CARGO_STAGE_TITLES = ['Принято', 'У импортёра', 'Введено в оборот', 'У клиента']

type CargoStaged = Pick<MarkingFileSummary, 'rows' | 'accepted' | 'acceptedPart' | 'importer' | 'importerPart' | 'circulated' | 'circulatedPart' | 'handed' | 'handedPart'>

export function cargoStages(item: CargoStaged): OrderStage[] {
  return [item.accepted, item.importer, item.circulated, item.handed]
    .map((done) => ({ done: Math.max(0, Math.min(done, item.rows)), total: item.rows }))
}

// Подсказки этапов логистики — как у клиента: «Название: сделано из всего строк» и частично дошедшие.
export function cargoStageDetails(item: CargoStaged): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const extra = [part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return cargoStages(item).map((stage, index) => [
    `${CARGO_STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
  ].filter(Boolean).join(' · '))
}

// Строк с вопросами (не ячеек).
export const waitingRows = (item: Pick<MarkingFileSummary, 'waiting'>) => item.waiting

// Возвращён с модерации на доработку и ещё не отправлен снова.
export const orderReturned = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent'>) => item.returnedAt !== null && item.sent === 0

// Подсказка каждого этапа: «Название: сделано из всего строк» и через « · » ненулевые подробности — возврат
// на доработку у «Модерировано», отклонённые у «Коды получены», частично дошедшие у этапов 6–10, ушедшие
// без логистики (direct) у этапов 6 и 7. Вопросы и замечания здесь не пишутся — они в колонке «Внимание». foreign — чужой заказ клиента (см. orderStatus): без возврата.
export function stageDetails(item: Order & Pick<MarkingFileSummary, 'shippedPart' | 'acceptedPart' | 'importerPart' | 'circulatedPart' | 'handedPart'>, foreign = false): string[] {
  const part = (count: number) => count > 0 ? `частично: ${count}` : ''
  const direct = item.direct > 0 ? `без логистики: ${item.direct}` : ''
  const extra = ['', !foreign && orderReturned(item) ? 'возвращён на доработку' : '', '', item.rejected > 0 ? `отклонено: ${item.rejected}` : '', '',
    part(item.shippedPart), part(item.acceptedPart), part(item.importerPart), part(item.circulatedPart), part(item.handedPart)]
  return orderStages(item).map((stage, index) => [
    `${STAGE_TITLES[index]}: ${stage.done} из ${stage.total} ${plural(stage.total, 'строки', 'строк', 'строк')}`,
    extra[index],
    index === 5 || index === 6 ? direct : '',
  ].filter(Boolean).join(' · '))
}

// Маркировка у каждой строки получена или отклонена, хоть одна — получена.
const allMarked = (item: Pick<MarkingFileSummary, 'rows' | 'received' | 'rejected'>) => item.received > 0 && item.received + item.rejected >= item.rows

// Статус, по приоритету: ждут ответа, есть замечания, отклонённые строки или возвращён на доработку
// (ждёт действий владельца) → все строки созданы, модерированы и получили коды (маркировки получены; «Коды создаются»
// и этапы 5–10 статус не меняют) → отправлено → в работе. Возвращённый не отправлен (sent = 0) — коды у него получены
// быть не могут, «Маркировки получены» он не перебивает; с отклонёнными строками заказ «Маркировки получены» не бывает.
// foreign — чужой заказ клиента (создал сотрудник): вопросы, замечания, возврат и отклонённые строки — работа сотрудников,
// «Нужно действие» у него не бывает; возвращённый и с кодами — «В работе».
export function orderStatus(item: Order & Pick<MarkingFileSummary, 'remarks'>, foreign = false): OrderStatus {
  if (foreign) return allMarked(item) && !orderReturned(item) ? 'done' : item.sent > 0 ? 'moderation' : 'work'
  if (orderReturned(item) || waitingRows(item) > 0 || item.remarks > 0 || item.rejected > 0) return 'action'
  const [ready, moderated, , received] = orderStages(item)
  if ([ready, moderated, received].every(stageDone)) return 'done'
  return item.sent > 0 ? 'moderation' : 'work'
}

// Статус для зрителя (плашка): действие нужно, но не от него (idle — шагов orderSteps у него нет) — по ходу
// маркировки.
function viewerStatus(item: Parameters<typeof orderStatus>[0], foreign: boolean, idle: boolean): OrderStatus {
  const status = orderStatus(item, foreign)
  return status === 'action' && idle ? orderStatus(item, true) : status
}

const STATUSES: Record<OrderStatus, { tone: string; label: string }> = {
  action: { tone: 'warn', label: 'Нужно действие' },
  done: { tone: 'ok', label: 'Маркировки получены' },
  moderation: { tone: 'info', label: 'На модерации' },
  work: { tone: 'info', label: 'В работе' },
}

// Черновик: не отправлен на модерацию, не возвращён на доработку и ещё не прошёл маркировку: заказ сотрудника получает
// коды и без отправки — у каждой строки маркировка или отказ, хоть одна маркировка.
export const orderDraft = (item: Pick<MarkingFileSummary, 'returnedAt' | 'sent' | 'rows' | 'received' | 'rejected'>) =>
  item.sent === 0 && item.returnedAt === null && !allMarked(item)

// Плашка статуса: черновик — серая «Черновик» (чужой заказ клиента, foreign, черновиком не бывает); у возвращённого на
// доработку — «Возвращён на доработку» вместо «Нужно действие» (тон тот же). idle — у зрителя нет шагов (orderSteps):
// плашка — по ходу маркировки (viewerStatus). ИИ ещё подбирает значения (parsing) — «Обрабатывается»: действий у заказа пока нет.
export function orderBadge(item: Order & Pick<MarkingFileSummary, 'remarks'>, foreign = false, idle = false): { tone: string; label: string } {
  if (item.parsing) return { tone: 'info', label: 'Обрабатывается' }
  if (!foreign && orderDraft(item)) return { tone: '', label: 'Черновик' }
  return !foreign && orderReturned(item) ? { tone: 'warn', label: 'Возвращён на доработку' } : STATUSES[viewerStatus(item, foreign, idle)]
}

// Заказ для плашки статуса в шапке страницы файла — из её таблицы, по смыслу как строка списка с сервера (setRows и
// summaryProgress): waiting — строк с вопросом, ready — без, sent — все строки после отправки,
// этапы — по статусам строк; remarks — неразобранных замечаний. Этапы 5–10 статус не меняют — 0.
export function pageOrder(rows: MarkingRow[], sent: boolean, returnedAt: string | null, remarks: number): Order & Pick<MarkingFileSummary, 'remarks'> {
  const stage = (name: MarkingRow['stage']) => rows.filter((row) => row.stage === name).length
  const waiting = rows.filter((row) => rowMatches(row, 'ask')).length
  return {
    rows: rows.length, ready: rows.length - waiting, waiting, sent: sent ? rows.length : 0,
    processing: stage('processing'), received: stage('received'), rejected: stage('rejected'), returnedAt, remarks,
    applied: 0, shipped: 0, direct: 0, accepted: 0, importer: 0, circulated: 0, handed: 0,
  }
}

// Пора ли маркировкам файла быть открытыми клиенту — как решает сервер (markingMarksReady): у каждой строки маркировка или
// отказ, хоть одна маркировка; заказ клиента или поставщика — отправлен, заказ сотрудника — с клиентом и не на доработке.
export function marksReady(file: Pick<MarkingFile, 'clientOrder' | 'sent' | 'clientId' | 'returnedAt'>, rows: MarkingRow[]): boolean {
  return allMarked(pageOrder(rows, file.sent, file.returnedAt, 0))
    && (file.clientOrder ? file.sent : file.clientId !== null && (file.sent || file.returnedAt === null))
}

// Плашки «Внимание» (tip — подсказка при наведении); пустой список — всё в порядке. foreign — чужой заказ клиента
// (см. orderStatus): только отклонённые, для справки, какие строки без кодов. stage — этап (индекс STAGE_TITLES), на котором ход.
export function orderAttention(item: Pick<MarkingFileSummary, 'waiting' | 'ask' | 'remarks' | 'rejected' | 'aiSkipped'>, foreign = false): { label: string; tip?: string; stage?: number }[] {
  const result: { label: string; tip?: string; stage?: number }[] = []
  const waiting = waitingRows(item)
  if (!foreign && waiting > 0) result.push({ label: `Ждут ответа: ${waiting}`, tip: `Ячеек без ответа: ${item.ask}`, stage: 0 })
  if (!foreign && item.remarks > 0) result.push({ label: `Замечаний: ${item.remarks}` })
  if (item.rejected > 0) result.push({ label: `Отклонено: ${item.rejected}`, tip: `Строк отклонено: ${item.rejected}` })
  if (!foreign && item.aiSkipped) result.push({ label: 'ИИ не проверял', tip: 'ИИ был недоступен: заказ проверила только программа' })
  return result
}

// Кто смотрит список.
export type Viewer = Pick<User, 'id' | 'role'>

// Поля заказа для orderSteps: строка списка или заказ страницы (ей необязательные поля известны не все: нет — 0 и false).
type Stepped = Order & Pick<MarkingFileSummary, 'ask' | 'remarks' | 'createdBy' | 'clientId' | 'importerId' | 'marksOpened' | 'clientNoLogin'>
  & Partial<Pick<MarkingFileSummary, 'importerWaiting' | 'toCirculate' | 'toHand' | 'importerActs' | 'clientWaiting' | 'checked' | 'editAsked' | 'editOpen' | 'rowsAsked'>>

// Может ли зритель править таблицу (и ответить на вопросы): клиент и поставщик — свой неотправленный, а отправленный —
// пока в нём есть строки, открытые им для правки (editOpen); импортёр — свой или взятый и отправленный, прочие — свой,
// администратор — любой; пока файл обрабатывается (parsing) — никто.
function canEdit(item: Pick<Stepped, 'createdBy' | 'importerId' | 'sent' | 'parsing' | 'editOpen'>, { id, role }: Viewer): boolean {
  if (item.parsing) return false
  const author = item.createdBy === id
  if (role === 'client' || role === 'supplier') return author && (item.sent === 0 || (item.editOpen ?? 0) > 0)
  return role === 'admin' || author || role === 'importer' && item.importerId === id && item.sent > 0
}

// Подсказка шагов, которые делаются не в заказе, а по накладным.
const ACCEPTANCE_TIP = 'Делается в «Приёмке»'

// Что с заказом делать сейчас именно этому человеку — по порядку работы; пусто — ход не его. Подписи вопросов, замечаний
// и отказов — те же, что у плашек orderAttention. Владелец кодов — клиент или поставщик (чужих заказов в их списке нет, кроме
// созданных для клиента сотрудником); в заказе, который создал импортёр (importerActs), — только он сам: отправляет логистике или сразу себе; за клиента без входа (clientNoLogin) коды наносит и отправляет администратор или автор заказа — импортёр, который чужой заказ только ведёт, с кодами не действует.
// Дальше по цепочке: импортёр принимает коды от логистики, вводит в оборот и передаёт клиенту, клиент заказа принимает
// переданное — всё по накладным в «Приёмке» (importerBill), о чём и говорит подсказка.
export function orderSteps(item: Stepped, viewer: Viewer): { label: string; tip?: string; stage?: number }[] {
  if (item.parsing) return []
  const steps: { label: string; tip?: string; stage?: number }[] = []
  const owner = viewer.role === 'client' || viewer.role === 'supplier', edits = canEdit(item, viewer)
  if (edits) steps.push(...orderAttention({ ...item, aiSkipped: false }))
  if (item.createdBy === viewer.id && orderReturned(item)) steps.push({ label: 'Исправьте и отправьте снова' })
  // Правка после кодов: владельцу — строки, которые ему открыли; тому, кто ведёт заказ (импортёр или администратор), —
  // просьбы владельца изменить строку и добавить строки.
  if (owner && item.createdBy === viewer.id && (item.editOpen ?? 0) > 0) steps.push({ label: `Измените строку: ${item.editOpen}` })
  if (edits && (viewer.role === 'admin' || viewer.role === 'importer')) {
    if ((item.editAsked ?? 0) > 0) steps.push({ label: `Разрешите правку: ${item.editAsked}` })
    if ((item.rowsAsked ?? 0) > 0) steps.push({ label: `Просят добавить строки: ${item.rowsAsked}` })
  }
  // Свой черновик без вопросов и замечаний: осталось проверить таблицу (непроверенную сервер на модерацию не примет) и
  // отправить на модерацию — клиент и поставщик кнопкой заказа, модератор из меню «⋯». Администратор и импортёр свой заказ
  // на модерацию не отправляют: маркировки получают сами.
  // ponytail: «проверили, потом изменили» список не знает (признака в строке нет) — зовёт отправлять, заказ сам попросит «Проверить».
  if (item.createdBy === viewer.id && viewer.role !== 'admin' && viewer.role !== 'importer' && item.rows > 0 && orderDraft(item) && item.waiting === 0 && item.remarks === 0)
    steps.push({ label: item.checked ? 'Отправьте на модерацию' : 'Проверьте таблицу', stage: 1 })
  const importerOwn = viewer.role === 'importer' && item.createdBy === viewer.id && item.clientId !== null
  if (item.marksOpened && (importerOwn || !item.importerActs && (owner || edits && item.clientNoLogin && viewer.role !== 'importer'))) {
    if (item.received > item.applied) steps.push({ label: `Нанесите коды: ${item.received - item.applied}`, stage: 4 })
    // shipped — строки, ушедшие целиком: ушедшие частично (shippedPart) остаются в разнице.
    if (item.applied > item.shipped) steps.push({ label: `${viewer.role === 'importer' ? 'Отправьте коды' : 'Отправьте логистике'}: ${item.applied - item.shipped}`, stage: 5 })
  }
  const accepting = (label: string, count = 0, stage: number) => { if (count > 0) steps.push({ label: `${label}: ${count}`, tip: ACCEPTANCE_TIP, stage }) }
  if (viewer.role === 'importer') {
    accepting('Примите коды', item.importerWaiting, 7)
    accepting('Введите в оборот', item.toCirculate, 8)
    accepting('Передайте клиенту', item.toHand, 9)
  }
  if (viewer.role === 'client' && item.clientId === viewer.id) accepting('Примите коды', item.clientWaiting, 9)
  return steps
}

// Этапы, на которых сейчас ход зрителя, — по его шагам (orderSteps): в списке их ячейки жёлтые.
export const stepStages = (item: Stepped, viewer: Viewer): number[] => orderSteps(item, viewer).flatMap(({ stage }) => stage ?? [])

// Имя и число шага из его подписи: «Нанесите коды: 3» — «Нанесите коды» и 3; без числа («Исправьте и отправьте снова») — 1.
// ponytail: разбор подписи; понадобится иное — отдавать имя и число из orderSteps отдельными полями.
function stepParts(label: string) {
  const [, name, count] = /^(.*?)(?:: (\d+))?$/.exec(label)!
  return { name, count: count ? Number(count) : 1 }
}

// «Ваш ход» в шапке списка: шаги зрителя (orderSteps) по всем заказам списка, по порядку работы (шаг без этапа — после
// вопросов; шаги одного этапа — по алфавиту, чтобы порядок не зависел от порядка заказов). count — сумма чисел шага по
// заказам; у шага без числа — число заказов.
export function turnSteps(items: Stepped[], viewer: Viewer): { name: string; count: number }[] {
  const totals = new Map<string, { count: number; stage: number }>()
  for (const item of items) for (const step of orderSteps(item, viewer)) {
    const { name, count } = stepParts(step.label)
    totals.set(name, { count: (totals.get(name)?.count ?? 0) + count, stage: step.stage ?? 1 })
  }
  return [...totals].sort(([nameA, a], [nameB, b]) => a.stage - b.stage || nameA.localeCompare(nameB, 'ru')).map(([name, { count }]) => ({ name, count }))
}

// Есть ли у зрителя в заказе шаг с таким именем — фильтр списка по плашке «Ваш ход».
export const hasStep = (item: Stepped, viewer: Viewer, name: string) => orderSteps(item, viewer).some((step) => stepParts(step.label).name === name)

// Колонка «Внимание»: плашки-сведения и шаги зрителя, которых среди них нет. «Ждут ответа» (этап 0) видит тот, кто может
// ответить (canEdit), и все — в свободном заказе; автору отправленного заказа и в заказе, который ведёт другой, её нет.
export function orderNotes(item: MarkingFileSummary, viewer: Viewer, foreign = false) {
  if (item.parsing) return []
  const own = canEdit(item, viewer) || item.free
  const chips = orderAttention(item, foreign).filter((chip) => own || chip.stage !== 0)
  return [...chips, ...orderSteps(item, viewer).filter((step) => !chips.some((chip) => chip.label === step.label))]
}

// Поиск по клиенту заказа и имени файла без учёта регистра, ё/е и неразрывных пробелов; пустой запрос — все.
export function orderMatches(item: Pick<MarkingFileSummary, 'name' | 'clientName'>, query: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/\u00A0/g, ' ')
  const needle = norm(query.trim())
  return !needle || norm(item.clientName).includes(needle) || norm(item.name).includes(needle)
}

// Списки заказов импортера и администратора: «Мои» — создал, ведёт или держит его коды (holdsCodes), «Свободные» — никем не взятые
// (кроме тех, где у каждой строки уже маркировка или отказ: брать в работу нечего), «Все».
export type OrderScope = 'mine' | 'free' | 'all'

type Scoped = Pick<MarkingFileSummary, 'createdBy' | 'importerId' | 'free' | 'holdsCodes' | 'importerWaiting' | 'rows' | 'received' | 'rejected'>

export const orderTakeable = (item: Pick<Scoped, 'free' | 'rows' | 'received' | 'rejected'>) => item.free && !allMarked(item)

// «Мои» — и заказ, коды которого ждут приёмки зрителя (importerWaiting): иначе шаг «Примите коды» был бы виден только во «Всех».
export function orderInScope(item: Scoped, scope: OrderScope, userId: number): boolean {
  if (scope === 'free') return orderTakeable(item)
  return scope === 'all' || item.createdBy === userId || item.importerId === userId || item.holdsCodes || item.importerWaiting > 0
}

// Счётчики переключателя списков.
export function scopeCounts(items: Scoped[], userId: number): Record<OrderScope, number> {
  const count = (scope: OrderScope) => items.filter((item) => orderInScope(item, scope, userId)).length
  return { mine: count('mine'), free: count('free'), all: items.length }
}

// Заказ в списке логиста. file — нет, если все его строки отклонены: такой заказ сервер в списке не отдаёт. bills — его
// накладные (новые сверху), в составе — только строки этого заказа; senders — отправители, кроме самого клиента.
// Числа — строк: rows — всего (и отклонённые), waiting — ждут приёмки, returned — вернул импортёр (они же в toSend),
// sent — ждут импортёра, accepted — принял импортёр. toSend — строки с кодами у логиста, count — кодов.
export type CargoOrder = {
  fileId: number; name: string; client: string; createdAt: string; file?: MarkingFileSummary
  bills: Shipment[]; senders: string[]
  rows: number; waiting: number; returned: number; sent: number; accepted: number; rejected: number
  toSend: { sourceRow: number; count: number }[]
}

// Заказы логиста из его списка заказов, накладных и склада: ждущие приёмки — первыми, дальше — как отдал сервер.
export function cargoOrders(files: MarkingFileSummary[], shipments: Shipment[], stock: CargoStockRow[]): CargoOrder[] {
  const known = new Map(files.map((file) => [file.id, file]))
  // Накладные (в составе — только строки заказа) и склад — по заказам.
  const billsOf = new Map<number, Shipment[]>(), stockOf = new Map<number, CargoStockRow[]>()
  const put = <T>(map: Map<number, T[]>, fileId: number, value: T) => map.set(fileId, map.get(fileId) ?? []).get(fileId)!.push(value)
  for (const bill of shipments) {
    const items = new Map<number, Shipment['items']>()
    for (const item of bill.items) put(items, item.fileId, item)
    for (const [fileId, own] of items) put(billsOf, fileId, { ...bill, items: own })
  }
  for (const row of stock) put(stockOf, row.fileId, row)
  const ids = new Set([...known.keys(), ...billsOf.keys()])
  const orders = [...ids].map((fileId): CargoOrder => {
    const file = known.get(fileId)
    const bills = billsOf.get(fileId) ?? []
    const items = bills.flatMap((bill) => bill.items)
    // Решения по строке в самой поздней накладной с ней; ждёт хоть в одной — ждёт.
    const last = new Map<number, { at: number; states: string[] }>()
    const waiting = new Set<number>()
    for (const bill of bills) for (const item of bill.items) {
      const { status } = itemState(item, bill), at = Date.parse(bill.createdAt), found = last.get(item.sourceRow)
      if (status === 'sent') waiting.add(item.sourceRow)
      if (!found || at > found.at) last.set(item.sourceRow, { at, states: [status] })
      else if (at === found.at) found.states.push(status)
    }
    const own = stockOf.get(fileId) ?? []
    const client = file ? file.clientName : items.find((item) => item.orderClient)?.orderClient || bills[0].clientName
    return {
      fileId, name: file?.name ?? items[0].fileName, client, createdAt: file?.createdAt ?? bills[0].createdAt, file, bills,
      senders: [...new Set(bills.map((bill) => bill.clientName))].filter((name) => name && name !== client),
      rows: Math.max(file?.rows ?? 0, last.size),
      waiting: waiting.size,
      returned: own.filter((row) => row.atCargo > 0 && row.returned).length,
      sent: own.filter((row) => row.sent > 0).length,
      accepted: own.filter((row) => row.accepted > 0).length,
      rejected: [...last].filter(([row, { states }]) => !waiting.has(row) && states.every((state) => state === 'rejected')).length,
      toSend: own.filter((row) => row.atCargo > 0).map((row) => ({ sourceRow: row.sourceRow, count: row.atCargo })),
    }
  })
  return [...orders.filter((order) => order.waiting > 0), ...orders.filter((order) => order.waiting === 0)]
}

// Вкладки списка логиста: «Принять», «Отправить импортёру» (заказ принят или отклонён целиком: ждущих строк нет),
// «Отправлено», «Отклонено», «Все».
export type CargoTab = 'take' | 'send' | 'gone' | 'rejected' | 'all'

export function inCargoTab(order: CargoOrder, tab: CargoTab): boolean {
  if (tab === 'take') return order.waiting > 0
  if (tab === 'send') return order.waiting === 0 && order.toSend.length > 0
  if (tab === 'gone') return order.sent > 0 || order.accepted > 0
  return tab === 'all' || order.rejected > 0
}

// Следующее действие логиста с заказом; на вкладках «Отправлено» и «Отклонено» его нет.
export function cargoAction(order: CargoOrder, tab: CargoTab): 'take' | 'send' | null {
  if (tab === 'gone' || tab === 'rejected') return null
  return order.waiting > 0 ? 'take' : order.toSend.length > 0 ? 'send' : null
}

// Плашка статуса — первое, что есть у заказа, по порядку; не у всех его строк — «: N». На вкладке «Отправлено» —
// только с «Отправлено импортёру», на «Отклонено» — всегда «Отклонено».
export function cargoState(order: CargoOrder, tab: CargoTab): { tone: string; label: string } {
  const circulated = order.file?.circulated ?? 0, handed = order.file?.handed ?? 0
  const rejected = { count: order.rejected, tone: 'error', label: 'Отклонено' }
  const { count, tone, label } = (tab === 'rejected' ? [rejected] : [
    { count: order.waiting, tone: 'warn', label: 'Ждёт приёмки' },
    { count: order.returned, tone: 'error', label: 'Вернул импортёр' },
    { count: order.toSend.length, tone: 'ok', label: 'Принято' },
    { count: order.sent, tone: 'ok', label: 'Отправлено импортёру' },
    { count: order.accepted - circulated, tone: 'ok', label: 'У импортёра' },
    { count: circulated - handed, tone: 'ok', label: 'Введено в оборот' },
    { count: handed, tone: 'ok', label: 'У клиента' },
    rejected,
  ].slice(tab === 'gone' ? 3 : 0)).find((state) => state.count > 0) ?? { count: order.rows, tone: 'ok', label: 'Принято' }
  return { tone, label: count < order.rows ? `${label}: ${count}` : label }
}

// Поиск логиста: клиент, отправитель, файл, № накладной, артикул и код коробки — строки (15271-003) или одной коробки
// (15271-003-002).
export function cargoMatches(order: CargoOrder, query: string): boolean {
  const items = order.bills.flatMap((bill) => bill.items)
  const box = query.trim().toLowerCase()
  return items.some((item) => item.boxCode && box.startsWith(`${item.boxCode.toLowerCase()}-`)) || orderMatches({
    clientName: [order.client, ...order.senders].join('\n'),
    name: [order.name, ...order.bills.flatMap((bill) => [`№ ${bill.id}`, `№${bill.id}`]), ...items.flatMap((item) => [item.article, item.boxCode ?? ''])].join('\n'),
  }, query)
}

// Строка запроса списка заказов (чьи заказы, вкладка, плашка, поиск, страница) — в sessionStorage вкладки: «Все заказы»
// из заказа и накладной возвращает в список таким, каким его оставили, — и после обновления страницы заказа. Пункт
// шапки «Маркировки» открывает список без выбора.
const LIST_SEARCH_KEY = 'marking.listSearch'
export function rememberList(search: string) {
  try { sessionStorage.setItem(LIST_SEARCH_KEY, search) } catch { /* не запомнится — вернёмся в список без выбора */ }
}
export function listPath() {
  try { return paths.marking() + (sessionStorage.getItem(LIST_SEARCH_KEY) ?? '') } catch { return paths.marking() }
}
