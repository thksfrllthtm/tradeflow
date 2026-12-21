import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { SideRow, codesText, rowsText, stockFiles } from './stockModel'
import { StockSelection, filePick } from './stockSelection'

// Отправка кодов без React: состав по файлам для окна подтверждения, подписи с окончаниями.

// Файл в окне подтверждения: что из него уходит и сколько кодов; clientName — клиент заказа.
export type SendFile = { fileId: number; fileName: string; clientName?: string; what: string; codes: number }

// По строке на файл с выбором, в порядке «Склада»: «целиком, 8 строк» (из файла ничего не отправляли), «весь остаток,
// 8 строк» (выбран весь остаток, но часть кодов файла уже отправлена или ждёт приёмки) или «2 строки из 12» (12 — строк файла на
// складе, как в подписи файла на «Складе»).
export function sendFiles(selection: StockSelection, rows: SideRow[]): SendFile[] {
  return stockFiles(rows).flatMap((file) => {
    const pick = filePick(file, selection)
    if (pick.state === 'none') return []
    const what = pick.state !== 'whole' ? `${rowsText(pick.rows)} из ${formatRuNumber(file.rows.length)}`
      : `${file.sent + file.accepted + file.waiting > 0 ? 'весь остаток' : 'целиком'}, ${rowsText(pick.rows)}`
    return [{ fileId: file.fileId, fileName: file.fileName, clientName: file.clientName, what, codes: pick.codes }]
  })
}

// Итоги импортёра: «65 кодов введены в оборот», «1 код передан клиенту», «65 кодов переданы клиентам».
export const circulatedText = (count: number) => `${codesText(count)} ${plural(count, 'введён', 'введены', 'введены')} в оборот`
export const handedText = (count: number, clients: number) => `${codesText(count)} ${plural(count, 'передан', 'переданы', 'переданы')} ${clients > 1 ? 'клиентам' : 'клиенту'}`
// «из 1 файла», «из 2 файлов».
export const fromFilesText = (count: number) => `из ${formatRuNumber(count)} ${plural(count, 'файла', 'файлов', 'файлов')}`
// «в 1 файле», «в 2 файлах».
export const inFilesText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'файле', 'файлах', 'файлах')}`
// «в 1 строке», «в 2 строках».
export const inRowsText = (count: number) => `в ${formatRuNumber(count)} ${plural(count, 'строке', 'строках', 'строках')}`
