import { describe, expect, it } from 'vitest'
import { CirculationLine, circulationDetails, countryName, declarationParts, goodsRows, missingFields, rowsDocument } from './circulation'
import type { CirculationDetails } from './importerStockApi'
import type { RowRule } from './shipmentsApi'

const PARTS = { kind: 'Декларация', number: 'ЕАЭС N RU Д-CN.РА01.В.12345/25', from: '2025-07-10', to: '2027-07-09' }
const DOCUMENT = 'Декларация ЕАЭС N RU Д-CN.РА01.В.12345/25 от 10.07.2025'
const line = (sourceRow: number, rule?: RowRule): CirculationLine =>
  ({ fileId: 1, sourceRow, count: 24, no: sourceRow, brand: '', article: '', name: '', color: '', sizes: '36–41', rule })

describe('declarationParts: код таможни и дата из номера ДТ', () => {
  it.each<[string, ReturnType<typeof declarationParts>]>([
    ['55403/241226/0012345', { customsCode: '55403', registeredAt: '2026-12-24' }],
    ['  10702070/010226/0000001 ', { customsCode: '10702070', registeredAt: '2026-02-01' }],
    ['55403/290228/0012345', { customsCode: '55403', registeredAt: '2028-02-29' }],
    // Дат нет в календаре.
    ['55403/310226/0012345', null],
    ['55403/290226/0012345', null],
    ['55403/241326/0012345', null],
    ['55403/000026/0012345', null],
    // Формат не тот.
    ['', null],
    ['55403/241226', null],
    ['5540/241226/0012345', null],
    ['554031234/241226/0012345', null],
    ['55403/241226/12345', null],
    ['55403/241226/00123456', null],
    ['55403-241226-0012345', null],
  ])('«%s»', (number, parts) => {
    expect(declarationParts(number)).toEqual(parts)
  })
})

describe('goodsRows: строки таблицы «Товары»', () => {
  it.each<[string, RowRule | undefined, [sizes: string, tnved: string][]]>([
    ['два кода — две строки', { tnved: '36–37: 6403911100; 38–41: 6403911800', document: '' }, [['36–37', '6403911100'], ['38–41', '6403911800']]],
    ['«?» — код пуст, размеры остаются', { tnved: '36–37: 6403911100; 38–41: ?', document: '' }, [['36–37', '6403911100'], ['38–41', '']]],
    ['код без размеров', { tnved: '6403911100', document: '' }, [['', '6403911100']]],
    ['лишняя «;» — не строка', { tnved: '36–37: 6403911100; ', document: '' }, [['36–37', '6403911100']]],
    ['ячейка правила пуста', { tnved: '', document: '' }, [['', '']]],
    ['правила нет', undefined, [['', '']]],
  ])('%s', (_, rule, expected) => {
    const rows = goodsRows(line(5, rule))
    expect(rows.map(({ id: _id, ...row }) => row)).toEqual(expected.map(([sizes, tnved]) => ({ fileId: 1, sourceRow: 5, sizes, tnved, declarationItem: '', originCountry: 'CN' })))
  })

  it('ключи правок разные — и у частей строки, и у одинаковых частей, и у разных строк', () => {
    const rule = { tnved: '36: 6403911100; 36: 6403911100', document: '' }
    expect(new Set([...goodsRows(line(5, rule)), ...goodsRows(line(6, rule))].map((row) => row.id)).size).toBe(4)
  })
})

describe('rowsDocument: документ строк', () => {
  const EMPTY = { kind: 'Сертификат', number: '', issuedAt: '' }
  const TAKEN = { kind: 'Декларация', number: 'ЕАЭС N RU Д-CN.РА01.В.12345/25', issuedAt: '2025-07-10' }
  const ruled: RowRule = { tnved: '', document: DOCUMENT, parts: PARTS }
  it.each<[string, (RowRule | undefined)[], ReturnType<typeof rowsDocument>]>([
    ['один на всех — поля из правила', [ruled, ruled], { document: TAKEN, fromRule: true, conflict: false }],
    ['тексты отличаются только пробелами по краям — тот же', [ruled, { ...ruled, document: ` ${DOCUMENT} ` }], { document: TAKEN, fromRule: true, conflict: false }],
    ['вписан вручную (частей нет) — поля пусты', [{ tnved: '', document: 'Сертификат № 5' }], { document: EMPTY, fromRule: false, conflict: false }],
    ['ни у одной строки нет', [undefined, { tnved: '', document: '' }], { document: EMPTY, fromRule: false, conflict: false }],
  ])('%s', (_, rules, expected) => {
    expect(rowsDocument(rules.map((rule, index) => line(index + 1, rule)))).toEqual(expected)
  })

  it.each<[string, RowRule | undefined]>([['другой документ', { ...ruled, document: 'Сертификат № 5' }], ['документа нет', { tnved: '', document: '' }], ['правила нет', undefined]])('у второй строки %s — конфликт', (_, second) => {
    expect(rowsDocument([line(1, ruled), line(2, second)]).conflict).toBe(true)
  })
})

const declaration = { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' }
const document = { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345', issuedAt: '2025-07-10' }
const good = { fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' }
const row = { ...good, id: '1:5|0|36–37', declarationItem: '1' }

describe('circulationDetails: вид запроса', () => {
  it('пробелы по краям убраны, страны — заглавными, из ТН ВЭД убраны все пробелы, служебного ключа строки нет', () => {
    expect(circulationDetails(
      { ...declaration, number: ' 55403/241226/0012345 ', customsCode: ' 55403 ', exportCountry: ' cn', packageCode: ' 0104600 ' },
      { ...document, number: ' ЕАЭС KG 417/043.CN.02.12345 ' },
      [{ ...row, tnved: ' 6403 91 110 0 ', declarationItem: ' 12 ', originCountry: 'kg' }],
    )).toEqual({ declaration: { ...declaration, packageCode: '0104600' }, document, goods: [{ ...good, declarationItem: 12, originCountry: 'KG' }] })
  })

  it.each([['', 0], ['0', 0], ['abc', 0], ['1000', 0], ['-1', 0], ['1.5', 0], ['1', 1], ['007', 7], ['999', 999]])('№ товара «%s» → %i', (declarationItem, expected) => {
    expect(circulationDetails(declaration, document, [{ ...row, declarationItem }]).goods[0].declarationItem).toBe(expected)
  })
})

describe('missingFields: что осталось заполнить', () => {
  const full: CirculationDetails = { declaration, document, goods: [good] }

  it('заполнено всё (код упаковки не обязателен) — пусто; ничего — все поля по порядку окна', () => {
    expect(missingFields(full)).toEqual([])
    const empty: CirculationDetails = {
      declaration: { number: '', registeredAt: '', customsCode: '', decisionCode: '10', decidedAt: '', exportCountry: '', packageCode: '' },
      document: { kind: 'Сертификат', number: '', issuedAt: '' },
      goods: [{ ...good, tnved: '', declarationItem: 0, originCountry: '' }],
    }
    const dt = ['номер ДТ', 'дата регистрации', 'код таможенного органа', 'дата и время решения', 'страна экспорта']
    const goods = ['ТН ВЭД', '№ товара в ДТ', 'страна происхождения']
    expect(missingFields(empty)).toEqual([...dt, 'номер документа соответствия', 'дата выдачи документа', ...goods])
    // Документы разные — их полей в окне нет.
    expect(missingFields(empty, true)).toEqual([...dt, ...goods])
  })

  const dt = (extra: Partial<CirculationDetails['declaration']>): CirculationDetails => ({ ...full, declaration: { ...declaration, ...extra } })
  // Неверна одна из двух строк товаров — поле названо один раз.
  const second = (extra: Partial<CirculationDetails['goods'][number]>): CirculationDetails => ({ ...full, goods: [good, { ...good, ...extra }] })
  it.each<[string, CirculationDetails, string]>([
    ['номер ДТ не того вида', dt({ number: '55403/241226/123' }), 'номер ДТ'],
    ['код таможни — 4 цифры', dt({ customsCode: '5540' }), 'код таможенного органа'],
    ['код таможни — 9 цифр', dt({ customsCode: '554031234' }), 'код таможенного органа'],
    ['решение без времени', dt({ decidedAt: '2026-12-24' }), 'дата и время решения'],
    // «26» в поле даты браузер отдаёт как 0026.
    ['решение, год 0026', dt({ decidedAt: '0026-12-24T16:20' }), 'дата и время решения'],
    ['дата регистрации, год 0026', dt({ registeredAt: '0026-12-24' }), 'дата регистрации'],
    ['дата документа, год 0025', { ...full, document: { ...document, issuedAt: '0025-07-10' } }, 'дата выдачи документа'],
    ['страна экспорта — одна буква', dt({ exportCountry: 'C' }), 'страна экспорта'],
    ['ТН ВЭД — 9 цифр', second({ tnved: '640391110' }), 'ТН ВЭД'],
    ['ТН ВЭД с буквой', second({ tnved: '640391110O' }), 'ТН ВЭД'],
    ['№ товара — 0', second({ declarationItem: 0 }), '№ товара в ДТ'],
    ['страна происхождения — цифры', second({ originCountry: '15' }), 'страна происхождения'],
  ])('%s', (_, details, label) => {
    expect(missingFields(details)).toEqual([label])
  })
})

it('countryName: название по коду; код не распознан или не дописан — пусто', () => {
  expect(['CN', 'KG', 'XX', 'C', '', '15'].map(countryName)).toEqual(['Китай', 'Киргизия', '', '', '', ''])
})
