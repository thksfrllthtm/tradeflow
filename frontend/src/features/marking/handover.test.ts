import { describe, expect, it } from 'vitest'
import { binDigits, buyerLabel, buyerOptions, type HandoverBuyer, handoverBuyers, handoverDetails, missingHandover, pickedBuyers, pickedRows, pickLabel } from './handover'
import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'
import type { MarkingClient } from './markingApi'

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

describe('покупатель — не клиент заказа', () => {
  const TEST: HandoverBuyer = { clientId: 1, name: 'Тест Клиент', bin: '123456789012' }
  const SECOND: HandoverBuyer = { clientId: 2, name: 'Второй Клиент', bin: '222222222222' }
  // Порядок сервера — не по имени; 8 — без входа.
  const CLIENTS: MarkingClient[] = [
    { id: 9, name: 'Яркий Клиент' }, { id: 7, name: 'Другой Клиент', bin: '987654321001' }, { id: 8, name: 'Клиент Без Входа', noLogin: true, bin: '888888888888' },
    { id: 2, name: 'Второй Клиент', bin: '999999999999' }, { id: 1, name: 'Тест Клиент', bin: '123456789012' },
  ]
  const other = { clientId: 7, orderClientId: 1, name: 'Другой Клиент', bin: '987654321001' }

  it('buyerOptions: первым клиент заказа, один раз; дальше — остальные со входом по имени; список сервера не переставлен', () => {
    expect(buyerOptions(TEST, CLIENTS).map(({ id, name }) => [id, name])).toEqual([[1, 'Тест Клиент'], [2, 'Второй Клиент'], [7, 'Другой Клиент'], [9, 'Яркий Клиент']])
    expect(CLIENTS.map(({ id }) => id)).toEqual([9, 7, 8, 2, 1])
  })

  it('buyerOptions: клиент заказа без входа — всё равно первый; списка нет — только он', () => {
    const silent = { clientId: 8, name: 'Клиент Без Входа', bin: '' }
    expect(buyerOptions(silent, CLIENTS).map(({ id }) => id)).toEqual([8, 2, 7, 1, 9])
    expect(buyerOptions(silent, [])).toEqual([{ id: 8, name: 'Клиент Без Входа' }])
  })

  it.each<[string, HandoverBuyer[], Record<number, number>, HandoverBuyer[]]>([
    ['не выбирали — без изменений', [TEST, SECOND], {}, [TEST, SECOND]],
    ['выбран другой — он с запомненным ИИН/БИН, рядом — клиент заказа; остальные на месте', [TEST, SECOND], { 1: 7 }, [other, SECOND]],
    ['ИИН/БИН другого не запомнен — пусто, а не номер клиента заказа', [TEST], { 1: 9 }, [{ clientId: 9, orderClientId: 1, name: 'Яркий Клиент', bin: '' }]],
    ['выбран клиент другого заказа этой передачи — ИИН/БИН из его строки, а не из списка', [TEST, SECOND], { 1: 2 }, [{ clientId: 2, orderClientId: 1, name: 'Второй Клиент', bin: '222222222222' }, SECOND]],
    ['двоим выбран один', [TEST, SECOND], { 1: 7, 2: 7 }, [other, { ...other, orderClientId: 2 }]],
    ['выбран сам клиент заказа — без изменений', [TEST], { 1: 1 }, [TEST]],
    ['такого клиента в списке нет — без изменений', [TEST], { 1: 404 }, [TEST]],
  ])('pickedBuyers: %s', (_, buyers, picks, expected) => {
    expect(pickedBuyers(buyers, picks, CLIENTS)).toEqual(expected)
  })

  it('pickedRows: у строк переадресованного клиента — имя выбранного, и принять ему есть кому; остальные строки прежние', () => {
    const own = row(1, { clientId: 1, clientName: 'Тест Клиент', clientAccepts: false })
    const second = row(2, { clientId: 2, clientName: 'Второй Клиент', clientAccepts: false })
    const nobody = row(3, { clientId: undefined, clientName: '', clientAccepts: false })
    expect(pickedRows([own, second, nobody], [other, SECOND])).toEqual([{ ...own, clientName: 'Другой Клиент', clientAccepts: true }, second, nobody])
    expect(pickedRows([own, second, nobody], [TEST, SECOND])).toEqual([own, second, nobody])
  })

  it('handoverDetails: orderClientId уходит только у переадресованного — у остальных нет и ключа', () => {
    const { buyers } = handoverDetails({ sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ ...other, bin: ' 987654321001 ' }, { ...SECOND, orderClientId: undefined }] })
    // toStrictEqual отличает «ключа нет» от undefined.
    expect(buyers).toStrictEqual([{ clientId: 7, orderClientId: 1, bin: '987654321001' }, { clientId: 2, bin: '222222222222' }])
  })

  it('pickLabel: покупатель один — без имени, несколько — с именем клиента заказа', () => {
    expect(pickLabel(TEST, [TEST])).toBe('Покупатель')
    expect(pickLabel(TEST, [TEST, SECOND])).toBe('Покупатель «Тест Клиент»')
  })

  it('missingHandover: один покупатель вместо двух — его ИИН/БИН в списке один раз', () => {
    const buyers = [{ ...other, bin: '' }, { ...other, orderClientId: 2, bin: '' }]
    expect(missingHandover({ sellerBin: '', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers }, buyers)).toEqual(['ИИН/БИН продавца', 'ИИН/БИН покупателя «Другой Клиент»'])
  })
})
