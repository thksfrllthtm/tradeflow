import type { ConfirmOptions } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import type { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { importerStockApi } from './importerStockApi'
import type { Bill, SendError, ShipmentStatus } from './shipmentsApi'
import { codesText, newKey, returnedText, rowsText } from './stock/stockModel'

// Накладная импортёру от логиста после приёмки: ввод в оборот и передача клиенту — без React. Общее у таблицы «Приёмки»
// (AcceptancePage) и страницы накладной (BillPage).

export type SteppedBill = Bill & { progress?: BillProgress[] | null }
// Следующий шаг импортёра (sent — принять) или чем накладная кончилась: done — передана клиенту.
export type ImporterStep = 'sent' | 'circulate' | 'handover' | 'done' | 'rejected'
export type NextStep = Exclude<ImporterStep, 'done' | 'rejected'>

export const NEXT_LABELS: Record<NextStep, string> = { sent: 'Принять', circulate: 'Ввести в оборот', handover: 'Передать клиенту' }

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

// «Ввести в оборот» и «Передать клиенту»: вопрос перед действием и сам запрос — все коды накладной, доступные для шага. Ответ
// потерян (нет связи, 5xx) — действие могло пройти: нашлось по ключу — это успех.
export function stepAction(bill: SteppedBill, step: 'circulate' | 'handover'): { question: ConfirmOptions; run: () => Promise<void> } {
  const circulate = step === 'circulate'
  const count = (row: BillProgress) => circulate ? row.accepted : row.circulated
  const rows = (bill.progress ?? []).filter((row) => count(row) > 0)
  const items = rows.map((row) => ({ fileId: row.fileId, sourceRow: row.sourceRow, count: count(row) }))
  return {
    question: {
      title: `${NEXT_LABELS[step]} накладную № ${bill.id}?`, action: circulate ? NEXT_LABELS[step] : 'Передать',
      text: `${rowsText(items.length)}, ${codesText(items.reduce((sum, item) => sum + item.count, 0))}. ${circulate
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
