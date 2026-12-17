import { describe, expect, it } from 'vitest'
import { Shipment, StockRow } from '../shipmentsApi'
import { fromFilesText, inFilesText, inRowsText, sendFiles, sendResult, sentText } from './stockSend'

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
  it('выбран весь остаток файла, часть кодов которого уже отправлена (sent или accepted), — «весь остаток, N строк»', () => {
    const rows = [{ ...stockRow(1, 1, 30, '2026-12-01'), sent: 5 }, stockRow(1, 2, 10, '2026-12-01'), { ...stockRow(2, 1, 40, '2026-12-09'), accepted: 60 }, stockRow(3, 1, 7, '2026-12-05')]
    expect(sendFiles({ '1:1': '30', '1:2': '10', '2:1': '40', '3:1': '7' }, rows).map((file) => file.what)).toEqual(['весь остаток, 1 строка', 'целиком, 1 строка', 'весь остаток, 2 строки'])
  })
})

describe('подписи с окончаниями', () => {
  it.each([[1, '1 код отправлен'], [2, '2 кода отправлены'], [5, '5 кодов отправлены'], [21, '21 код отправлен'], [1500, '1 500 кодов отправлены']])('%i — «%s»', (count, text) => {
    expect(sentText(count)).toBe(text)
  })

  it.each([[1, 'из 1 файла'], [2, 'из 2 файлов'], [5, 'из 5 файлов'], [21, 'из 21 файла']])('%i — «%s»', (count, text) => {
    expect(fromFilesText(count)).toBe(text)
  })

  it.each([[1, 'в 1 файле', 'в 1 строке'], [2, 'в 2 файлах', 'в 2 строках'], [5, 'в 5 файлах', 'в 5 строках'], [11, 'в 11 файлах', 'в 11 строках']])('%i — «%s», «%s»', (count, files, rows) => {
    expect([inFilesText(count), inRowsText(count)]).toEqual([files, rows])
  })
})

describe('итог отправки', () => {
  const shipment = (extra: Partial<Shipment>): Shipment => ({
    id: 9, status: 'sent', note: '', clientId: 3, clientName: '', cargoId: 7, cargoName: 'Урумчи Логистик', codeCount: 65, createdAt: '2026-12-14T08:00:00Z',
    decidedAt: null, items: [], rejectedBySystem: false, cargoDeleted: false, ...extra,
  })

  it('отправлена — «N кодов отправлены логистике Имя»', () => {
    expect(sendResult(shipment({}))).toEqual({ tone: 'ok', title: '65 кодов отправлены логистике Урумчи Логистик', note: 'Логистика примет или отклонит передачу. Ответ появится в списке передач.' })
    expect(sendResult(shipment({ codeCount: 1 })).title).toBe('1 код отправлен логистике Урумчи Логистик')
  })

  it('повтор вернул уже решённую передачу — её настоящий статус, а не «отправлены»', () => {
    expect(sendResult(shipment({ status: 'accepted' }))).toEqual({ tone: 'ok', title: 'Логистика Урумчи Логистик уже приняла эту передачу, 65 кодов', note: 'Коды у логистики.' })
    expect(sendResult(shipment({ status: 'rejected', note: 'Не тот рейс' }))).toEqual({ tone: 'error', title: 'Логистика Урумчи Логистик отклонила эту передачу, 65 кодов вернулись на склад', note: 'Причина: «Не тот рейс»' })
    expect(sendResult(shipment({ status: 'rejected', rejectedBySystem: true, codeCount: 1 }))).toEqual({ tone: 'error', title: 'Передача отклонена, 1 код вернулся на склад', note: '' })
    // Причину системы пишет сервер («Карго удалён», «Карго отключён») — в заголовке с маленькой буквы, без кавычек и строки «Причина».
    expect(sendResult(shipment({ status: 'rejected', rejectedBySystem: true, note: 'Логистика отключена' }))).toEqual({ tone: 'error', title: 'Передача отклонена: логистика отключена, 65 кодов вернулись на склад', note: '' })
    expect(sendResult(shipment({ status: 'accepted', cargoDeleted: true })).title).toBe('Логистика Урумчи Логистик (удалён) уже приняла эту передачу, 65 кодов')
  })
})
