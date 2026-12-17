import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Shipment } from '../shipmentsApi'
import { SideRow, cargoLabel, codesText, returnedText, rowsText, stockFiles, systemRejectedTitle } from './stockModel'
import { StockSelection, filePick } from './stockSelection'

// Отправка кодов карго без React: состав по файлам для окна подтверждения, подписи с окончаниями, итог отправки.

// Файл в окне подтверждения: что из него уходит и сколько кодов; clientName — клиент заказа (склады карго и импортёра).
export type SendFile = { fileId: number; fileName: string; clientName?: string; what: string; codes: number }

// По строке на файл с выбором, в порядке «Склада»: «целиком, 8 строк» (из файла ничего не отправляли), «весь остаток,
// 8 строк» (выбран весь остаток, но часть кодов файла уже отправлена) или «2 строки из 12» (12 — строк файла на
// складе, как в подписи файла на «Складе»).
export function sendFiles(selection: StockSelection, rows: SideRow[]): SendFile[] {
  return stockFiles(rows).flatMap((file) => {
    const pick = filePick(file, selection)
    if (pick.state === 'none') return []
    const what = pick.state !== 'whole' ? `${rowsText(pick.rows)} из ${formatRuNumber(file.rows.length)}`
      : `${file.sent + file.accepted > 0 ? 'весь остаток' : 'целиком'}, ${rowsText(pick.rows)}`
    return [{ fileId: file.fileId, fileName: file.fileName, clientName: file.clientName, what, codes: pick.codes }]
  })
}

// «65 кодов отправлены», «1 код отправлен».
export const sentText = (count: number) => `${codesText(count)} ${plural(count, 'отправлен', 'отправлены', 'отправлены')}`
// Итоги импортёра: «65 кодов введены в оборот», «1 код передан клиенту», «65 кодов переданы клиентам».
export const circulatedText = (count: number) => `${codesText(count)} ${plural(count, 'введён', 'введены', 'введены')} в оборот`
export const handedText = (count: number, clients: number) => `${codesText(count)} ${plural(count, 'передан', 'переданы', 'переданы')} ${clients > 1 ? 'клиентам' : 'клиенту'}`
// «из 1 файла», «из 2 файлов».
export const fromFilesText = (count: number) => `из ${formatRuNumber(count)} ${plural(count, 'файла', 'файлов', 'файлов')}`
// «в 1 файле», «в 2 файлах».
export const inFilesText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'файле', 'файлах', 'файлах')}`
// «в 1 строке», «в 2 строках».
export const inRowsText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'строке', 'строках', 'строках')}`

// Получатель передачи в подписях: «Логистика» / «Импортёр» (кто), dat — кому, acc — кого (выбрать), gen — у кого, many — кого нет
// («Импортёров пока нет»); fem — женский род («логистика приняла», «одной логистике»).
export type Recipient = { nom: string; dat: string; acc: string; gen: string; many: string; fem?: boolean }
export const TO_CARGO: Recipient = { nom: 'Логистика', dat: 'логистике', acc: 'логистику', gen: 'логистики', many: 'логистики', fem: true }
export const TO_IMPORTER: Recipient = { nom: 'Импортёр', dat: 'импортёру', acc: 'импортёра', gen: 'импортёра', many: 'импортёров' }

// Итог отправки в полосе. Повтор запроса (тот же ключ) возвращает уже созданную передачу с настоящим статусом:
// получатель мог её уже принять или отклонить — тогда показан он, а не «отправлены». Получатель — в cargo* передачи.
export function sendResult(shipment: Shipment, to: Recipient = TO_CARGO): { tone: 'ok' | 'error'; title: string; note: string } {
  const cargo = cargoLabel(shipment)
  const codes = shipment.codeCount
  if (shipment.status === 'accepted') return { tone: 'ok', title: `${to.nom} ${cargo} уже принял${to.fem ? 'а' : ''} эту передачу, ${codesText(codes)}`, note: `Коды у ${to.gen}.` }
  // Отклонила система — причина в заголовке, без строки «Причина» (как в баннере «Склада»).
  if (shipment.status === 'rejected') return shipment.rejectedBySystem
    ? { tone: 'error', title: systemRejectedTitle(shipment, codes), note: '' }
    : { tone: 'error', title: `${to.nom} ${cargo} отклонил${to.fem ? 'а' : ''} эту передачу, ${returnedText(codes)} на склад`, note: shipment.note ? `Причина: «${shipment.note}»` : '' }
  return { tone: 'ok', title: `${sentText(codes)} ${to.dat} ${cargo}`, note: `${to.nom} примет или отклонит передачу. Ответ появится в списке передач.` }
}
