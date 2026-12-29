import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import type { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { type CirculationDetails, type HandoverDetails, importerStockApi } from './importerStockApi'
import { type OrderStage, type PathStep, type PlacePart, type PlaceRow, type PlaceSegment, type PlaceStep, dayText, daysText, earliest, latest, orderMatches, placeStep, shortText, sum } from './markingList'
import { type Bill, type SendError, type ShipmentInput, type ShipmentStatus, itemState } from './shipmentsApi'
import { newKey, returnedText, rowsText, stockKey } from './stock/stockModel'

// Накладная импортёру от логиста после приёмки: ввод в оборот и передача клиенту — без React. Общее у списков «Приёмки»
// (ImporterBills, AcceptancePage) и страницы накладной (BillPage).

// clientName — клиенты заказов накладной (ImporterShipment): столбец «Клиент» списка.
export type SteppedBill = Bill & { progress?: BillProgress[] | null; clientName?: string }
// Следующий шаг импортёра (sent — принять) или чем накладная кончилась: done — передана клиенту.
export type ImporterStep = 'sent' | 'circulate' | 'handover' | 'done' | 'rejected'
export type NextStep = Exclude<ImporterStep, 'done' | 'rejected'>

export const NEXT_LABELS: Record<NextStep, string> = { sent: 'Принять', circulate: 'Ввести в оборот', handover: 'Передать клиенту' }
// Шаг получателя — теми же словами, что плашки «Ваш ход» и «Внимание» в «Маркировках»: в «Приёмке» клиента и в строке накладной.
export const TURNS: Record<NextStep, string> = { sent: 'Примите коды', circulate: 'Введите в оборот', handover: 'Передайте клиенту' }
// Этапы накладной — как последние этапы заказа в «Маркировках» (у клиента и логиста — только первый); TURN_STAGE — этап, где шаг
// получателя.
export const STAGES = ['Принято', 'Введено в оборот', 'У клиента']
export const TURN_STAGE: Record<NextStep, number> = { sent: 0, circulate: 1, handover: 2 }

const total = (rows: BillProgress[], key: 'accepted' | 'circulated' | 'clientWaiting' | 'handed') => rows.reduce((sum, row) => sum + row[key], 0)

// Пока есть коды не в обороте — «Ввести в оборот», потом — «Передать клиенту». null — накладная принята, а где её коды, не
// известно (старый сервер не присылает progress): кнопки нет.
export function importerStep({ status, progress }: SteppedBill): ImporterStep | null {
  if (status !== 'accepted') return status
  const rows = progress ?? []
  if (total(rows, 'accepted') > 0) return 'circulate'
  if (total(rows, 'circulated') > 0) return 'handover'
  return total(rows, 'clientWaiting') + total(rows, 'handed') > 0 ? 'done' : null
}

// Шаг, который делает сам импортёр; ход не его — null.
export const nextStep = (step: ImporterStep | null): NextStep | null => step === 'done' || step === 'rejected' ? null : step

// Принято кодов: по принятым строкам, без недостачи.
const acceptedCodes = (bill: Bill) => bill.items.reduce((sum, item) => itemState(item, bill).status === 'accepted' ? sum + item.count - (item.missing ?? 0) : sum, 0)

// Этапы накладной в кодах: принято получателем; у импортёра ещё — введено в оборот (вместе с уже переданным клиенту) и принято
// клиентом (по progress). Всего — кодов в накладной: неприехавшие коды до 100% не дают ни на одном этапе.
export function billStages(bill: SteppedBill, importer: boolean): OrderStage[] {
  const rows = bill.progress ?? []
  const done = importer
    ? [acceptedCodes(bill), rows.reduce((sum, row) => sum + row.circulated + row.clientWaiting + row.handed, 0), total(rows, 'handed')]
    : [acceptedCodes(bill)]
  return done.map((count) => ({ done: Math.max(0, Math.min(count, bill.codeCount)), total: bill.codeCount }))
}
// Подсказки этапов: «Принято: 180 из 180 кодов».
export const stageDetails = (stages: OrderStage[]) => stages.map((stage, at) =>
  `${STAGES[at]}: ${formatRuNumber(stage.done)} из ${formatRuNumber(stage.total)} ${plural(stage.total, 'кода', 'кодов', 'кодов')}`)

// Шаг импортёра с принятыми кодами; stepCount — сколько кодов строки для него доступно.
export type Move = 'circulate' | 'handover'
const stepCount = (row: BillProgress, step: Move) => step === 'circulate' ? row.accepted : row.circulated
// Шаги, которые можно сделать со строками rows, — по порядку работы.
export const rowSteps = (rows: BillProgress[]) => (['circulate', 'handover'] as const).filter((step) => rows.some((row) => stepCount(row, step) > 0))
// Строки накладной, с которыми делается шаг: все, где для него есть коды, или только отмеченные (keys — stockKey; пусто — все).
export const stepRows = (bill: SteppedBill, step: Move, keys?: Set<string>) =>
  (bill.progress ?? []).filter((row) => stepCount(row, step) > 0 && (!keys?.size || keys.has(stockKey(row))))
// Те же строки с числом кодов — состав запроса.
export const stepItems = (bill: SteppedBill, step: Move, keys?: Set<string>): ShipmentInput[] =>
  stepRows(bill, step, keys).map((row) => ({ fileId: row.fileId, sourceRow: row.sourceRow, count: stepCount(row, step) }))
// Сколько кодов затронет шаг — число на его кнопке.
export const stepCodes = (bill: SteppedBill, step: Move, keys?: Set<string>) => stepRows(bill, step, keys).reduce((sum, row) => sum + stepCount(row, step), 0)

// Что и почему вернул клиент — по строкам с одной причиной вместе.
function returnedTip(rows: BillProgress[]) {
  const groups = new Map<string, ReturnedCodes>()
  for (const { returned } of rows) {
    if (!returned) continue
    const key = JSON.stringify([returned.note.trim(), returned.bySystem, Boolean(returned.boxes?.length)]), same = groups.get(key)
    groups.set(key, same ? { ...same, count: same.count + returned.count, boxes: [...same.boxes ?? [], ...returned.boxes ?? []] } : returned)
  }
  return [...groups.values()].map((codes) => returnedText(codes, 'Клиент')).join(' · ')
}

// Статус принятой накладной (или её строки) по самым отставшим кодам; status — значок бейджа (ShipmentBadge), tone — его цвет:
// «Ждёт клиента» — серый (ход не импортёра, жёлтый — только его шаги). null — статус обычный, по приёмке: коды ещё не в обороте
// или о них ничего не известно.
export function progressState(rows: BillProgress[]): { status: ShipmentStatus; tone: string; label: string; tip: string } | null {
  if (rows.some((row) => row.returned)) return { status: 'rejected', tone: 'error', label: 'Вернул клиент', tip: returnedTip(rows) }
  if (total(rows, 'accepted') > 0) return null
  if (total(rows, 'circulated') > 0) return { status: 'accepted', tone: 'ok', label: 'Введено в оборот', tip: '' }
  if (total(rows, 'clientWaiting') > 0) return { status: 'sent', tone: '', label: 'Ждёт клиента', tip: '' }
  return total(rows, 'handed') > 0 ? { status: 'accepted', tone: 'ok', label: 'У клиента', tip: '' } : null
}

// Кому уйдут коды и что будет дальше: приёмка клиентом (clientAccepts) или сразу «У клиента». clientAccepts мог устареть (вход
// клиента отключили после загрузки списка) — оговорка об этом и там, где приёмка ждётся; про «сразу» — один раз, в конце.
// sure — все покупатели выбраны вместо клиентов заказов: отключённому такому сервер откажет, «сразу у клиента» не будет — без оговорки.
// recall — передаёт администратор за отключённого импортёра: ошибочную накладную он отзывает сам (BillPage).
export function handOverText(rows: BillProgress[], sure = false, recall = false) {
  const names = (accepts: boolean) => [...new Set(rows.flatMap((row) => row.clientName && row.clientAccepts === accepts ? [`«${row.clientName}»`] : []))]
  const accepting = names(true), silent = names(false), nobody = rows.some((row) => !row.clientName)
  const clients = [...new Set([...accepting, ...silent])]
  const atOnce = 'коды сразу перейдут в «У клиента», отменить это нельзя.'
  const without = [
    silent.length > 0 && `${clients.length > 1 || nobody ? `У ${silent.join(', ')} приёмки` : 'Приёмки'} не будет`,
    nobody && `${clients.length > 0 ? 'У части строк клиент' : 'Клиент'} в заказе не указан, приёмки не будет`,
  ].filter(Boolean).join('. ')
  return [
    clients.length === 1 ? `Клиент — ${clients[0]}.` : clients.length > 1 && `Клиенты — ${clients.join(', ')}: каждому своя накладная.`,
    accepting.length > 0 && (recall ? 'Если ошиблись, накладную можно отозвать, пока клиент её не принял.' : 'Если ошиблись, клиент может отклонить накладную — коды вернутся к вам.'),
    accepting.length === 0 ? `${without}: ${atOnce}`
      : without ? `${without}. Если приёмки нет${sure ? '' : ' или вход клиента отключён'}, ${atOnce}`
        : !sure && `Если вход клиента отключён, ${atOnce}`,
  ].filter(Boolean).join(' ')
}

// «Ввести в оборот» и «Передать клиенту»: запрос — все коды накладной, доступные для шага, или только коды отмеченных строк
// (keys). Перед шагом — окно (CirculateDialog, HandoverDialog), его данные — details. Ответ потерян (нет связи, 5xx) — действие
// могло пройти: нашлось по ключу — это успех. importer — за какого импортёра действует администратор.
export function stepAction(bill: SteppedBill, step: Move, keys?: Set<string>, importer?: number): { run: (details?: CirculationDetails | HandoverDetails) => Promise<void> } {
  const circulate = step === 'circulate'
  const items = stepItems(bill, step, keys)
  return {
    run: async (details) => {
      const key = newKey()
      try {
        await (circulate ? importerStockApi.circulate : importerStockApi.handOver)(bill.id, items, key, details, importer)
      } catch (reason) {
        const { status } = reason as SendError
        const lost = !status || status >= 500
        if (!lost || !(await (circulate ? importerStockApi.circulateByKey(key, importer) : importerStockApi.handOverByKey(key, importer)).catch(() => null))) throw reason
      }
    },
  }
}

// Подписи «Приёмки» обращены к импортёру («у вас», «вами»). Администратор, который действует за отключённого импортёра
// (acting), читает их про импортёра: «у импортёра», «импортёром».
// ponytail: замена слов в готовой подписи; подписей с обращением станет больше — отдельные тексты для администратора.
// Только целые слова: «как вам» и «словами» не трогаем.
const WORD = 'А-Яа-яЁё', word = (text: string) => new RegExp(`(^|[^${WORD}])${text}(?![${WORD}])`, 'g')
const ACTING: [RegExp, string][] = [[word('к вам'), '$1к импортёру'], [word('([Уу]) вас'), '$1$2 импортёра'], [word('вами'), '$1импортёром']]
export const forActing = (text: string, acting: boolean) => acting ? ACTING.reduce((out, [from, to]) => out.replace(from, to), text) : text

// Список импортёра «Где товар» (ImporterBills) — как список логиста (cargo… в markingList): места по порядку цепочки, title —
// подпись сегмента полосы, group — заголовок группы. «Отклонено» — только группа: товара там нет.
export type BillPlace = 'take' | 'circulate' | 'handover' | 'waiting' | 'client' | 'rejected'
type HeldPlace = Exclude<BillPlace, 'rejected'>
export const BILL_PLACES: { place: BillPlace; title: string; group: string }[] = [
  { place: 'take', title: 'Едет к вам', group: 'Примите коды' },
  { place: 'circulate', title: 'У вас, не в обороте', group: 'Введите в оборот' },
  { place: 'handover', title: 'У вас, в обороте', group: 'Передайте клиенту' },
  { place: 'waiting', title: 'Ждёт клиента', group: 'Ждёт клиента' },
  { place: 'client', title: 'У клиента', group: 'У клиента' },
  { place: 'rejected', title: '', group: 'Отклонено' },
]
// Места, где ход импортёра.
export const billTurn = (place: BillPlace) => place === 'take' || place === 'circulate' || place === 'handover'

// Где коды накладной по строкам; не принята — нигде.
const progressOf = ({ status, progress }: SteppedBill) => status === 'accepted' ? progress ?? [] : []

// Кодов накладной в каждом месте.
export function billAt(bill: SteppedBill): Record<HeldPlace, number> {
  const rows = progressOf(bill)
  return { take: bill.status === 'sent' ? bill.codeCount : 0, circulate: total(rows, 'accepted'), handover: total(rows, 'circulated'), waiting: total(rows, 'clientWaiting'), client: total(rows, 'handed') }
}

// Группа накладной — одна, по самому отставшему шагу; где коды принятой, не известно (importerStep — null) — «У клиента»: от
// импортёра там ничего не ждут.
export function billPlace(bill: SteppedBill): BillPlace {
  const step = importerStep(bill)
  if (step === 'sent') return 'take'
  if (step === 'done') return total(progressOf(bill), 'clientWaiting') > 0 ? 'waiting' : 'client'
  return step ?? 'client'
}

// Поиск в «Приёмке»: отправитель (who), номер накладной, файл и артикул; у импортёра — ещё клиенты накладной (client).
export const billMatches = (bill: Bill & { who: string }, query: string, client = '') =>
  orderMatches({ clientName: `${bill.who}\n${client}`, name: [`№ ${bill.id}`, ...bill.items.flatMap((item) => [item.fileName, item.article])].join('\n') }, query)

// Имена клиентов строк без повторов; в recipient их может быть несколько через запятую.
const clientsText = (names: (string | undefined)[]) => [...new Set(names.flatMap((name) => name?.split(', ') ?? []))].filter(Boolean).join(', ')
// Кому коды строки ушли; не известно — клиент заказа.
const sentTo = (row: BillProgress) => row.recipient || row.clientName
// Имена для пояснения шага; те же, что в столбце «Клиент» накладной, — пусто: рядом они уже написаны.
function stepNames(bill: SteppedBill, names: (string | undefined)[]) {
  const text = clientsText(names), list = text.split(', '), shown = new Set(bill.clientName?.split(', '))
  return list.length === shown.size && list.every((name) => shown.has(name)) ? '' : text
}

// Сколько дней накладная стоит на своём месте (billPlace) и что с ней там.
export function billStep(bill: SteppedBill, now: Date): PlaceStep {
  const place = billPlace(bill), rows = progressOf(bill)
  const step = (since: string | null, note: string, tone?: 'error') => placeStep(since, now, billTurn(place) || place === 'waiting', note, tone)
  if (place === 'take') return step(bill.createdAt, 'ждёт приёмки')
  if (place === 'circulate') {
    // Возврат клиента важнее остального: его коды снова ждут передачи, хотя накладная ещё на вводе в оборот.
    const back = rows.filter((row) => row.returned).length
    if (back > 0) return step(bill.decidedAt, `вернул клиент: ${rowsText(back)}`, 'error')
    // Отклонённая строка принятой накладной — не приехавшая целиком.
    const taken = bill.items.filter((item) => itemState(item, bill).status === 'accepted'), gone = bill.items.length - taken.length
    const short = [gone > 0 && `${plural(gone, 'не приехала', 'не приехали', 'не приехало')} ${rowsText(gone)}`, shortText(taken)].filter(Boolean).join(' · ')
    if (short) return step(bill.decidedAt, short, 'error')
    const left = rows.filter((row) => row.accepted > 0).length
    return step(bill.decidedAt, left < taken.length ? `не в обороте ${rowsText(left)} из ${taken.length}` : 'принято полностью')
  }
  if (place === 'handover') {
    const own = rows.filter((row) => row.circulated > 0), returned = own.filter((row) => row.returned).length
    const since = earliest(own.map((row) => row.returned ? row.returned.at : row.circulatedSince))
    if (returned > 0) return step(since, `вернул клиент: ${rowsText(returned)}`, 'error')
    const clients = own.map((row) => row.clientName)
    return step(since, clients.some(Boolean) ? stepNames(bill, clients) || 'ждёт передачи' : 'клиент не указан')
  }
  if (place === 'waiting') {
    const own = rows.filter((row) => row.clientWaiting > 0)
    return step(earliest(own.map((row) => row.waitingSince)), stepNames(bill, own.map(sentTo)) || 'клиент ещё не принял')
  }
  if (place === 'client') {
    const own = rows.filter((row) => row.handed > 0), handed = latest(own.map((row) => row.handedAt))
    return step(null, own.length === 0 ? 'принято' : [stepNames(bill, own.map(sentTo)), handed ? `передано ${dayText(handed, now)}` : 'передано'].filter(Boolean).join(' · '))
  }
  return step(null, bill.note.trim() || 'отклонено', 'error')
}

// Полоса «Где товар» импортёра (PlaceSegment): count — накладных в группе места, mine — его ход; acting — forActing.
export function billStrip(bills: SteppedBill[], now: Date, acting = false): PlaceSegment<HeldPlace>[] {
  return BILL_PLACES.flatMap(({ place, title }) => {
    if (place === 'rejected') return []
    const held = bills.filter((bill) => billAt(bill)[place] > 0)
    const own = held.filter((bill) => billPlace(bill) === place), count = own.length
    const codes = sum(held, (bill) => billAt(bill)[place])
    const billsText = `${count} ${plural(count, 'накладная', 'накладные', 'накладных')}`
    // Дней ждёт клиента самая долгая накладная; меньше трёх — не пишем.
    const days = place === 'waiting' ? Math.max(0, ...own.map((bill) => billStep(bill, now).days ?? 0)) : 0
    const sub = count === 0 ? held.length === 0 ? 'нет накладных' : `в ${held.length} ${plural(held.length, 'накладной', 'накладных', 'накладных')}` : {
      take: `${billsText} ${plural(count, 'ждёт', 'ждут', 'ждут')} приёмки`,
      circulate: `${billsText} · введите в оборот`,
      handover: `${billsText} · передайте клиенту`,
      waiting: days >= 3 ? `${billsText} · ${plural(count, 'не принята', 'не приняты', 'не приняты')} ${daysText(days)}` : billsText,
      client: `${billsText} ${plural(count, 'передана', 'переданы', 'переданы')} полностью`,
    }[place]
    return [{ place, title: forActing(title, acting), codes, unit: plural(codes, 'код', 'кода', 'кодов'), count, sub, mine: count > 0 && billTurn(place), tone: days >= 3 ? 'warn' as const : undefined }]
  })
}

// Строки раскрытой накладной — по порядку её позиций; acting — forActing.
export function billRows(bill: SteppedBill, acting = false): PlaceRow[] {
  const progress = new Map(progressOf(bill).map((row) => [stockKey(row), row]))
  return bill.items.map((item) => {
    const { status } = itemState(item, bill), row = progress.get(stockKey(item)), decidedAt = item.decidedAt ?? bill.decidedAt
    const parts: (PlacePart & { at?: string | null })[] = []
    const add = (label: string, count: number, at?: string | null, note = '', tone: PlacePart['tone'] = 'ok') => { if (count > 0) parts.push({ label, tone, count, note, at }) }
    if (status === 'sent') add('Ждёт приёмки', item.count, bill.createdAt, '', 'warn')
    if (row) {
      const { returned } = row
      add(forActing('У вас, не в обороте', acting), row.accepted, decidedAt, shortText([item]))
      if (returned) add('Вернул клиент', row.circulated, returned.at, [forActing('у вас, в обороте', acting), returned.note.trim()].filter(Boolean).join(' · '), 'error')
      else add(forActing('У вас, в обороте', acting), row.circulated, row.circulatedSince, row.clientName)
      add('Ждёт клиента', row.clientWaiting, row.waitingSince, sentTo(row))
      add('У клиента', row.handed, row.handedAt, sentTo(row))
    }
    // Отклонённая строка принятой накладной — не приехавшая целиком, как на странице накладной (BillPage).
    if (parts.length === 0 && status === 'rejected') add(bill.status === 'accepted' ? 'Не приехало' : 'Отклонено', item.count, decidedAt, item.note?.trim() || bill.note.trim(), 'error')
    return {
      article: item.article, name: item.name, sizes: item.sizes, codes: sum(parts, (part) => part.count),
      parts: parts.map(({ label, tone, count, note }) => ({ label, tone, count, note })), since: parts[0]?.at || null,
    }
  })
}

// «Путь накладной» — случившиеся шаги по порядку; «: N» — строк. Отклонила система (импортёра отключали) — без «вами»;
// отклонённые строки принятой накладной — не приехавшие; acting — forActing.
export function billPath(bill: SteppedBill, acting = false): PathStep[] {
  const items = bill.items.map((item) => ({ ...itemState(item, bill), decidedAt: item.decidedAt ?? bill.decidedAt }))
  const waiting = items.filter((item) => item.status === 'sent').length
  const taken = items.filter((item) => item.status === 'accepted'), refused = items.filter((item) => item.status === 'rejected')
  const rows = progressOf(bill)
  const circulated = rows.filter((row) => row.circulated + row.clientWaiting + row.handed > 0), returned = rows.filter((row) => row.returned)
  const sent = rows.filter((row) => row.clientWaiting > 0), handed = rows.filter((row) => row.handed > 0)
  const steps: (PathStep & { count: number })[] = [
    { count: waiting, label: `Ждёт приёмки: ${waiting}`, at: bill.createdAt, tone: 'warn' },
    { count: taken.length, label: taken.length < items.length ? `Принято вами: ${taken.length}` : 'Принято вами', at: latest(taken.map((item) => item.decidedAt)) },
    { count: refused.length, label: `${bill.status === 'accepted' ? 'Не приехало' : bill.rejectedBySystem || refused.some((item) => item.bySystem) ? 'Отклонено' : 'Отклонено вами'}: ${refused.length}`, at: latest(refused.map((item) => item.decidedAt)), tone: 'error' },
    { count: circulated.length, label: `Введено в оборот: ${circulated.length}`, at: latest(circulated.map((row) => row.circulatedAt)) },
    { count: sent.length, label: `Ждёт клиента: ${sent.length}`, at: earliest(sent.map((row) => row.waitingSince)) },
    { count: returned.length, label: `Клиент вернул: ${returned.length}`, at: latest(returned.map((row) => row.returned?.at)), tone: 'error' },
    { count: handed.length, label: `У клиента: ${handed.length}`, at: latest(handed.map((row) => row.handedAt)) },
  ]
  return steps.filter((step) => step.count > 0).map(({ label, at, tone }) => ({ label: forActing(label, acting), at, tone }))
}
