import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Shipment, StockRow } from '../shipmentsApi'
import { cargoLabel, codesText, returnedText, rowsText, stockFiles } from './stockModel'
import { StockSelection, filePick } from './stockSelection'

// Отправка кодов карго без React: состав по файлам для окна подтверждения, подписи с окончаниями, итог отправки.

// Файл в окне подтверждения: что из него уходит и сколько кодов.
export type SendFile = { fileId: number; fileName: string; what: string; codes: number }

// По строке на файл с выбором, в порядке «Склада»: «целиком, 8 строк» или «2 строки из 12» (12 — строк файла на
// складе, как в подписи файла на «Складе»).
export function sendFiles(selection: StockSelection, rows: StockRow[]): SendFile[] {
  return stockFiles(rows).flatMap((file) => {
    const pick = filePick(file, selection)
    if (pick.state === 'none') return []
    const what = pick.state === 'whole' ? `целиком, ${rowsText(pick.rows)}` : `${rowsText(pick.rows)} из ${formatRuNumber(file.rows.length)}`
    return [{ fileId: file.fileId, fileName: file.fileName, what, codes: pick.codes }]
  })
}

// «65 кодов отправлены», «1 код отправлен».
export const sentText = (count: number) => `${codesText(count)} ${plural(count, 'отправлен', 'отправлены', 'отправлены')}`
// «из 1 файла», «из 2 файлов».
export const fromFilesText = (count: number) => `из ${formatRuNumber(count)} ${plural(count, 'файла', 'файлов', 'файлов')}`
// «в 1 файле», «в 2 файлах».
export const inFilesText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'файле', 'файлах', 'файлах')}`
// «в 1 строке», «в 2 строках».
export const inRowsText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'строке', 'строках', 'строках')}`

// Итог отправки в полосе. Повтор запроса (тот же ключ) возвращает уже созданную передачу с настоящим статусом:
// карго мог её уже принять или отклонить — тогда показан он, а не «отправлены».
export function sendResult(shipment: Shipment): { tone: 'ok' | 'error'; title: string; note: string } {
  const cargo = cargoLabel(shipment)
  const codes = shipment.codeCount
  if (shipment.status === 'accepted') return { tone: 'ok', title: `Карго ${cargo} уже принял эту передачу, ${codesText(codes)}`, note: 'Коды у карго.' }
  if (shipment.status === 'rejected') {
    const back = `${returnedText(codes)} на склад`
    return { tone: 'error', title: shipment.rejectedBySystem ? `Передача отклонена, ${back}` : `Карго ${cargo} отклонил эту передачу, ${back}`, note: shipment.note ? `Причина: «${shipment.note}»` : '' }
  }
  return { tone: 'ok', title: `${sentText(codes)} карго ${cargo}`, note: 'Карго примет или отклонит передачу. Ответ появится в списке передач.' }
}
