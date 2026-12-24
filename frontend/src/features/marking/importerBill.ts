import type { ConfirmOptions } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import type { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { importerStockApi } from './importerStockApi'
import type { OrderStage } from './markingList'
import { type Bill, type SendError, type ShipmentStatus, itemState } from './shipmentsApi'
import { codesText, newKey, returnedText, rowsText, stockKey } from './stock/stockModel'

// Накладная импортёру от логиста после приёмки: ввод в оборот и передача клиенту — без React. Общее у таблицы «Приёмки»
// (AcceptancePage) и страницы накладной (BillPage).

export type SteppedBill = Bill & { progress?: BillProgress[] | null }
// Следующий шаг импортёра (sent — принять) или чем накладная кончилась: done — передана клиенту.
export type ImporterStep = 'sent' | 'circulate' | 'handover' | 'done' | 'rejected'
export type NextStep = Exclude<ImporterStep, 'done' | 'rejected'>

export const NEXT_LABELS: Record<NextStep, string> = { sent: 'Принять', circulate: 'Ввести в оборот', handover: 'Передать клиенту' }
// Шаг получателя — теми же словами, что плашки «Ваш ход» и «Внимание» в «Маркировках»: в плашке-фильтре, в строке списка и в
// строке накладной.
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
const stepRows = (bill: SteppedBill, step: Move, keys?: Set<string>) =>
  (bill.progress ?? []).filter((row) => stepCount(row, step) > 0 && (!keys?.size || keys.has(stockKey(row))))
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
function handOverText(rows: BillProgress[]) {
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
    accepting.length > 0 && 'Если ошиблись, клиент может отклонить накладную — коды вернутся к вам.',
    accepting.length === 0 ? `${without}: ${atOnce}` : `${without && `${without}. `}Если ${without && 'приёмки нет или '}вход клиента отключён, ${atOnce}`,
  ].filter(Boolean).join(' ')
}

// «Ввести в оборот» и «Передать клиенту»: вопрос перед действием и сам запрос — все коды накладной, доступные для шага, или
// только коды отмеченных строк (keys). Ответ потерян (нет связи, 5xx) — действие могло пройти: нашлось по ключу — это успех.
export function stepAction(bill: SteppedBill, step: Move, keys?: Set<string>): { question: ConfirmOptions; run: () => Promise<void> } {
  const circulate = step === 'circulate'
  const rows = stepRows(bill, step, keys)
  const items = rows.map((row) => ({ fileId: row.fileId, sourceRow: row.sourceRow, count: stepCount(row, step) }))
  return {
    question: {
      title: keys?.size ? `${NEXT_LABELS[step]} отмеченные строки?` : `${NEXT_LABELS[step]} накладную № ${bill.id}?`, action: circulate ? NEXT_LABELS[step] : 'Передать',
      text: `${keys?.size ? `Накладная № ${bill.id}: ` : ''}${rowsText(items.length)}, ${codesText(items.reduce((sum, item) => sum + item.count, 0))}. ${circulate
        ? 'Отменить ввод в оборот нельзя, приёмку после него — тоже.' : handOverText(rows)}`,
    },
    run: async () => {
      const key = newKey()
      try {
        await (circulate ? importerStockApi.circulate(bill.id, items, key) : importerStockApi.handOver(bill.id, items, key))
      } catch (reason) {
        const { status } = reason as SendError
        const lost = !status || status >= 500
        if (!lost || !(await (circulate ? importerStockApi.circulateByKey(key) : importerStockApi.handOverByKey(key)).catch(() => null))) throw reason
      }
    },
  }
}
