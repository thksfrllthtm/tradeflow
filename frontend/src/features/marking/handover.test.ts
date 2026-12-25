import { describe, expect, it } from 'vitest'
import { binDigits, buyerLabel, type HandoverBuyer, handoverBuyers, handoverDetails, missingHandover } from './handover'
import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'

const row = (sourceRow: number, extra: Partial<BillProgress> = {}): BillProgress =>
  ({ fileId: 1, sourceRow, accepted: 0, circulated: 24, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, clientId: 5, ...extra })
const SEMIN: HandoverBuyer = { clientId: 5, name: 'ИП Сёмин', bin: '' }
const ALFA: HandoverBuyer = { clientId: 3, name: 'ТОО Альфа', bin: '' }

it.each([
  ['', ''],
  ['1234 5678 9012', '123456789012'],
  ['БИН: 12-34a', '1234'],
  ['1234567890123456', '123456789012'],
])('binDigits: «%s» → «%s»', (text, expected) => {
  expect(binDigits(text)).toBe(expected)
})

describe('handoverBuyers: покупатели строк', () => {
  it('каждый клиент один раз, по порядку появления, а не по номеру; запомненный ИИН/БИН — из clientBin, нет — пусто', () => {
    expect(handoverBuyers([row(1), row(2, { clientId: 3, clientName: 'ТОО Альфа', clientBin: '987654321098' }), row(3)]))
      .toEqual([SEMIN, { ...ALFA, bin: '987654321098' }])
  })

  it('клиент не указан (0) или старый сервер без clientId — покупателя нет, остальные на месте', () => {
    expect(handoverBuyers([row(1, { clientId: 0, clientName: '' }), row(2, { clientId: undefined }), row(3)])).toEqual([SEMIN])
  })
})

it('handoverDetails: пробелы по краям убраны, у покупателя уходят только clientId и ИИН/БИН', () => {
  const buyer = { ...SEMIN, bin: ' 987654321098 ' }
  expect(handoverDetails({ sellerBin: ' 123456789012 ', operationType: 'Реализация', paperNumber: '  АПП 15 ', paperDate: '2026-12-25', buyers: [buyer] }))
    .toEqual({ sellerBin: '123456789012', operationType: 'Реализация', paperNumber: 'АПП 15', paperDate: '2026-12-25', buyers: [{ clientId: 5, bin: '987654321098' }] })
})

it('buyerLabel: покупатель один — без имени, несколько — с именем', () => {
  expect(buyerLabel(SEMIN, [SEMIN])).toBe('ИИН/БИН покупателя')
  expect(buyerLabel(SEMIN, [SEMIN, ALFA])).toBe('ИИН/БИН покупателя «ИП Сёмин»')
})

describe('missingHandover: что осталось заполнить', () => {
  const details = (sellerBin: string, ...buyers: HandoverDetails['buyers']): HandoverDetails => ({ sellerBin, operationType: 'Реализация', paperNumber: '', paperDate: '', buyers })
  const SELLER = 'ИИН/БИН продавца', BUYER = 'ИИН/БИН покупателя'
  it.each<[string, HandoverDetails, HandoverBuyer[], string[]]>([
    ['заполнено всё, номер и дата документа не обязательны', details('123456789012', { clientId: 5, bin: '987654321098' }), [SEMIN], []],
    ['пусто — продавец, затем покупатели по порядку', details('', { clientId: 5, bin: '' }, { clientId: 3, bin: '' }), [SEMIN, ALFA], [SELLER, `${BUYER} «ИП Сёмин»`, `${BUYER} «ТОО Альфа»`]],
    ['по 11 цифр', details('12345678901', { clientId: 5, bin: '98765432109' }), [SEMIN], [SELLER, BUYER]],
    ['13 цифр у продавца', details('1234567890123', { clientId: 5, bin: '987654321098' }), [SEMIN], [SELLER]],
    ['не заполнен только второй покупатель', details('123456789012', { clientId: 5, bin: '987654321098' }, { clientId: 3, bin: '' }), [SEMIN, ALFA], [`${BUYER} «ТОО Альфа»`]],
    ['покупателей нет — нужен только продавец', details(''), [], [SELLER]],
    ['год «26» в дате документа (браузер отдаёт 0026) — исправить; дата с годом 20ГГ — в порядке', { ...details('123456789012'), paperDate: '0026-12-25' }, [], ['дата документа']],
    ['дата документа с годом 20ГГ', { ...details('123456789012'), paperDate: '2026-12-25' }, [], []],
  ])('%s', (_, form, buyers, expected) => {
    expect(missingHandover(form, buyers)).toEqual(expected)
  })
})
