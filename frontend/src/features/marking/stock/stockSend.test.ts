import { describe, expect, it } from 'vitest'
import { StockRow } from '../shipmentsApi'
import { fromFilesText, inFilesText, inRowsText, sendFiles } from './stockSend'

const stockRow = (fileId: number, sourceRow: number, stock: number, fileCreatedAt: string): StockRow =>
  ({ fileId, sourceRow, stock, fileName: `файл ${fileId}.xlsx`, fileCreatedAt, name: '', article: '', sizes: '', sent: 0, accepted: 0 })

describe('состав передачи по файлам', () => {
  it('по строке на файл с выбором, в порядке «Склада» (новые сверху): «целиком, N строк» или «N строк из M»', () => {
    // Файл 1 старше файла 2; у файла 2 строка без остатка — «целиком» без неё, но «из» считает все строки файла на складе.
    const rows = [stockRow(1, 1, 30, '2026-12-01'), stockRow(1, 2, 10, '2026-12-01'), stockRow(1, 3, 5, '2026-12-01'), stockRow(2, 1, 40, '2026-12-09'), stockRow(2, 2, 0, '2026-12-09'), stockRow(9, 1, 7, '2026-12-05')]
    expect(sendFiles({ '1:1': '30', '1:3': '2', '2:1': '40' }, rows)).toEqual([
      { fileId: 2, fileName: 'файл 2.xlsx', what: 'целиком, 1 строка', codes: 40 },
      { fileId: 1, fileName: 'файл 1.xlsx', what: '2 строки из 3', codes: 32 },
    ])
  })
})

describe('состав передачи: «целиком» или «весь остаток»', () => {
  it('выбран весь остаток файла, часть кодов которого уже отправлена (sent, accepted или ждёт приёмки клиентом), — «весь остаток, N строк»', () => {
    const rows = [{ ...stockRow(1, 1, 30, '2026-12-01'), sent: 5 }, stockRow(1, 2, 10, '2026-12-01'), { ...stockRow(2, 1, 40, '2026-12-09'), accepted: 60 }, stockRow(3, 1, 7, '2026-12-05'), { ...stockRow(4, 1, 8, '2026-11-30'), waiting: 2 }]
    expect(sendFiles({ '1:1': '30', '1:2': '10', '2:1': '40', '3:1': '7', '4:1': '8' }, rows).map((file) => file.what)).toEqual(['весь остаток, 1 строка', 'целиком, 1 строка', 'весь остаток, 2 строки', 'весь остаток, 1 строка'])
  })
})

describe('подписи с окончаниями', () => {
  it.each([[1, 'из 1 файла'], [2, 'из 2 файлов'], [5, 'из 5 файлов'], [21, 'из 21 файла']])('%i — «%s»', (count, text) => {
    expect(fromFilesText(count)).toBe(text)
  })

  it.each([[1, 'в 1 файле', 'в 1 строке'], [2, 'в 2 файлах', 'в 2 строках'], [5, 'в 5 файлах', 'в 5 строках'], [11, 'в 11 файлах', 'в 11 строках']])('%i — «%s», «%s»', (count, files, rows) => {
    expect([inFilesText(count), inRowsText(count)]).toEqual([files, rows])
  })
})
