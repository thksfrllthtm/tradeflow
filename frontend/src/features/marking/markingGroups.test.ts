import { describe, expect, it } from 'vitest'
import { MarkingCell, MarkingResult, MarkingRow } from './markingApi'
import { applyDecision, applyEdit, applyToRows, BY_CALC, BY_HUMAN, countStatuses, recountRow, sameCells, selectOptions, sourceCells, toClipboardText } from './markingGroups'

const fields = [
  { key: 'brand', title: 'Торговая марка', options: ['24PFM', 'Nike'] },
  { key: 'article', title: 'Артикул' },
  { key: 'upper', title: 'Материал верха', options: ['Искусственная кожа', 'Натуральная кожа', 'Текстиль'] },
  { key: 'lining', title: 'Материал подкладки', options: ['Искусственная кожа', 'Текстиль'] },
]

const cell = (source: string, value: string, status: MarkingCell['status'], extra: Partial<MarkingCell> = {}): MarkingCell => ({ source, value, status, ...extra })

const result = (rows: Record<string, MarkingCell>[]): MarkingResult => ({
  fileName: 'заказ.xls', sheets: ['Лист1'], sheet: 'Лист1', fields,
  rows: rows.map((cells, index) => ({ sourceRow: index + 2, cells })),
  ai: { used: [], error: '' },
})

// Строки 2–6. «Иск. кожа» в верхе: две пустые (ask), без пробела — другой текст, у словаря и «как есть» — другие значения.
const data = () => result([
  { upper: cell('Иск.  Кожа', '', 'ask', { options: ['Искусственная кожа'], note: 'не узнали' }), lining: cell('иск. кожа', '', 'ask'), article: cell('A-1', 'A-1', 'ok') },
  { upper: cell('иск. кожа', '', 'ask'), lining: cell('текстиль', 'Текстиль', 'ok') },
  { upper: cell('иск.кожа', '', 'ask') },
  { upper: cell('ИСК. КОЖА', 'Искусственная кожа', 'fixed') },
  { upper: cell(' иск. кожа ', 'Текстиль', 'ok') },
])

describe('applyDecision', () => {
  it('тот же текст из файла (без учёта регистра и лишних пробелов) и то же значение — ответ человека; остальное не трогается', () => {
    const before = data()
    const next = applyDecision(before, 'upper', 'иск. кожа', '', 'Натуральная кожа')
    expect(next.rows.map((row) => row.cells.upper)).toEqual([
      // Варианты и пояснение остаются.
      { source: 'Иск.  Кожа', value: 'Натуральная кожа', status: 'fixed', by: 'человек', options: ['Искусственная кожа'], note: 'не узнали' },
      { source: 'иск. кожа', value: 'Натуральная кожа', status: 'fixed', by: 'человек' },
      // Другой текст (без пробела) и другие значения (словарь, «как есть») — не трогаются.
      { source: 'иск.кожа', value: '', status: 'ask' },
      { source: 'ИСК. КОЖА', value: 'Искусственная кожа', status: 'fixed' },
      { source: ' иск. кожа ', value: 'Текстиль', status: 'ok' },
    ])
    // Другое поле с тем же текстом и значением не трогается; нетронутые строки — те же объекты.
    expect(next.rows[0].cells.lining).toEqual({ source: 'иск. кожа', value: '', status: 'ask' })
    expect(next.rows[0].cells.article).toEqual({ source: 'A-1', value: 'A-1', status: 'ok' })
    expect(next.rows[2]).toBe(before.rows[2])
    expect(next.rows[3]).toBe(before.rows[3])
    expect(next.rows.map((row) => row.sourceRow)).toEqual([2, 3, 4, 5, 6])
    expect(next.fileName).toBe('заказ.xls')
  })

  it('исправляет и словарные, и подошедшие как есть ячейки — по их текущему значению', () => {
    const dictionary = applyDecision(data(), 'upper', 'Иск. кожа', 'Искусственная кожа', 'Натуральная кожа')
    expect(dictionary.rows.map((row) => [row.cells.upper.value, row.cells.upper.status, row.cells.upper.by]))
      .toEqual([['', 'ask', undefined], ['', 'ask', undefined], ['', 'ask', undefined], ['Натуральная кожа', 'fixed', 'человек'], ['Текстиль', 'ok', undefined]])

    const ok = applyDecision(data(), 'upper', 'иск. кожа', 'Текстиль', 'Искусственная кожа')
    expect(ok.rows[4].cells.upper).toEqual({ source: ' иск. кожа ', value: 'Искусственная кожа', status: 'fixed', by: 'человек' })
    expect(ok.rows.slice(0, 4).map((row) => row.cells.upper.status)).toEqual(['ask', 'ask', 'ask', 'fixed'])
  })

  it('исправляет решённое ИИ и решённое человеком', () => {
    const mixed = result([
      { upper: cell('кожа', 'Текстиль', 'ai', { by: 'claude, deepseek', options: ['Текстиль'], note: 'ИИ' }) },
      { upper: cell('Кожа', 'Текстиль', 'fixed', { by: BY_HUMAN }) },
      { upper: cell('кожа', 'Натуральная кожа', 'ai', { by: 'claude' }) },
    ])
    expect(applyDecision(mixed, 'upper', 'КОЖА', 'Текстиль', 'Искусственная кожа').rows.map((row) => row.cells.upper)).toEqual([
      { source: 'кожа', value: 'Искусственная кожа', status: 'fixed', by: 'человек', options: ['Текстиль'], note: 'ИИ' },
      { source: 'Кожа', value: 'Искусственная кожа', status: 'fixed', by: 'человек' },
      { source: 'кожа', value: 'Натуральная кожа', status: 'ai', by: 'claude' },
    ])
  })

  it('ё и е в тексте из файла не различаются', () => {
    const yo = result([{ upper: cell('Кожзам ёлочка', '', 'ask') }, { upper: cell('кожзам елочка', '', 'ask') }])
    expect(applyDecision(yo, 'upper', 'КОЖЗАМ ЕЛОЧКА', '', 'Текстиль').rows.map((row) => row.cells.upper.value)).toEqual(['Текстиль', 'Текстиль'])
  })

  it('пустой источник — меняет ячейки с пустым (или из пробелов) текстом и тем же значением', () => {
    const empty = result([{ upper: cell('', '', 'ask') }, { upper: cell(' ', '', 'ask') }, { upper: cell('кожа', '', 'ask') }, { upper: cell('', 'Текстиль', 'ok') }])
    expect(applyDecision(empty, 'upper', '', '', 'Текстиль').rows.map((row) => [row.cells.upper.value, row.cells.upper.status]))
      .toEqual([['Текстиль', 'fixed'], ['Текстиль', 'fixed'], ['', 'ask'], ['Текстиль', 'ok']])
  })

  it('строки без этого поля остаются как есть', () => {
    const next = applyDecision(data(), 'lining', 'иск. кожа', '', 'Искусственная кожа')
    expect(next.rows[0].cells.lining).toEqual({ source: 'иск. кожа', value: 'Искусственная кожа', status: 'fixed', by: 'человек' })
    expect(next.rows[2].cells).toEqual({ upper: { source: 'иск.кожа', value: '', status: 'ask' } })
  })

  it('не мутирует исходный объект', () => {
    const before = data()
    const copy = structuredClone(before)
    const next = applyDecision(before, 'upper', 'иск. кожа', '', 'Искусственная кожа')
    expect(before).toEqual(copy)
    expect(next).not.toBe(before)
    expect(next.rows).not.toBe(before.rows)
  })
})

describe('sameCells', () => {
  it('считает ячейки поля с тем же текстом из файла и тем же значением', () => {
    expect(sameCells(data(), 'upper', 'ИСК. КОЖА', '')).toBe(2)
    expect(sameCells(data(), 'upper', 'иск. кожа', 'Искусственная кожа')).toBe(1)
    expect(sameCells(data(), 'upper', 'иск. кожа', 'Текстиль')).toBe(1)
    expect(sameCells(data(), 'upper', 'иск.кожа', '')).toBe(1)
  })

  it('другое поле, неизвестный текст или значение — свои счёты', () => {
    expect(sameCells(data(), 'lining', 'иск. кожа', '')).toBe(1)
    expect(sameCells(data(), 'upper', 'сетка', '')).toBe(0)
    expect(sameCells(data(), 'upper', 'иск. кожа', 'Натуральная кожа')).toBe(0)
    expect(sameCells(data(), 'brand', 'иск. кожа', '')).toBe(0)
  })

  it('ё/е и пустой текст', () => {
    const rows = result([{ upper: cell('ёлка', '', 'ask') }, { upper: cell('Елка', '', 'ask') }, { upper: cell('', '', 'ask') }, { upper: cell('  ', '', 'ask') }])
    expect(sameCells(rows, 'upper', 'ЕЛКА', '')).toBe(2)
    expect(sameCells(rows, 'upper', '', '')).toBe(2)
  })

  it('нет строк — ноль', () => {
    expect(sameCells(result([]), 'upper', 'кожа', '')).toBe(0)
  })
})

describe('sourceCells', () => {
  it('считает ячейки поля с этим текстом из файла при любом значении и статусе', () => {
    // Строки 2, 3, 5, 6: '' (ask) ×2, словарь, «как есть»; «иск.кожа» без пробела — другой текст.
    expect(sourceCells(data(), 'upper', 'ИСК. КОЖА')).toBe(4)
    expect(sourceCells(data(), 'upper', 'иск.кожа')).toBe(1)
  })

  it('другое поле, неизвестный текст, нет строк', () => {
    expect(sourceCells(data(), 'lining', 'иск. кожа')).toBe(1)
    expect(sourceCells(data(), 'brand', 'иск. кожа')).toBe(0)
    expect(sourceCells(data(), 'upper', 'сетка')).toBe(0)
    expect(sourceCells(result([]), 'upper', 'кожа')).toBe(0)
  })

  it('ё/е и пустой текст', () => {
    const rows = result([{ upper: cell('ёлка', '', 'ask') }, { upper: cell('Елка', 'Текстиль', 'ok') }, { upper: cell('', '', 'ask') }, { upper: cell('  ', 'Текстиль', 'fixed') }])
    expect(sourceCells(rows, 'upper', 'ЕЛКА')).toBe(2)
    expect(sourceCells(rows, 'upper', '')).toBe(2)
  })
})

describe('countStatuses', () => {
  it('считает fixed, ai и ask по всем ячейкам, ok не считает', () => {
    const counts = result([
      { brand: cell('a', 'a', 'ok'), upper: cell('b', 'b', 'fixed'), lining: cell('c', '', 'ask'), article: cell('d', 'd', 'ask') },
      { brand: cell('a', 'a', 'ai'), upper: cell('b', 'b', 'fixed'), lining: cell('c', 'c', 'ok') },
    ])
    expect(countStatuses(counts)).toEqual({ fixed: 2, ai: 1, ask: 2 })
  })

  it('пустой результат — нули', () => {
    expect(countStatuses(result([]))).toEqual({ fixed: 0, ai: 0, ask: 0 })
  })
})

describe('selectOptions', () => {
  it('сначала предложенные, потом остальные, без повторов', () => {
    expect(selectOptions(['Текстиль', 'Искусственная кожа'], ['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Войлок']))
      .toEqual(['Текстиль', 'Искусственная кожа', 'Натуральная кожа', 'Войлок'])
    expect(selectOptions(['Nike', 'Nike'], ['24PFM', 'Nike'])).toEqual(['Nike', '24PFM'])
  })

  it('работает без предложенных и без списка', () => {
    expect(selectOptions(undefined, ['a', 'b'])).toEqual(['a', 'b'])
    expect(selectOptions(['a'], undefined)).toEqual(['a'])
    expect(selectOptions()).toEqual([])
  })
})

describe('applyToRows', () => {
  it('значение человека только в этом поле у строк sourceRows; остальные строки и поля — те же объекты', () => {
    const before = data()
    const next = applyToRows(before, 'upper', [3, 5], 'Текстиль')
    expect(next.rows.map((row) => row.cells.upper)).toEqual([
      { source: 'Иск.  Кожа', value: '', status: 'ask', options: ['Искусственная кожа'], note: 'не узнали' },
      // Строка 3 — тот же текст и значение, что у строки 2, но меняется только она.
      { source: 'иск. кожа', value: 'Текстиль', status: 'fixed', by: 'человек' },
      { source: 'иск.кожа', value: '', status: 'ask' },
      { source: 'ИСК. КОЖА', value: 'Текстиль', status: 'fixed', by: 'человек' },
      { source: ' иск. кожа ', value: 'Текстиль', status: 'ok' },
    ])
    expect(next.rows[0]).toBe(before.rows[0])
    expect(next.rows[2]).toBe(before.rows[2])
    expect(next.rows[4]).toBe(before.rows[4])
    expect(next.rows[1].cells.lining).toBe(before.rows[1].cells.lining)
    expect(next.rows.map((row) => row.sourceRow)).toEqual([2, 3, 4, 5, 6])
  })

  it('строки без этого поля пропускаются', () => {
    const before = data()
    const next = applyToRows(before, 'lining', [2, 4], 'Текстиль')
    expect(next.rows[0].cells.lining).toEqual({ source: 'иск. кожа', value: 'Текстиль', status: 'fixed', by: 'человек' })
    expect(next.rows[2]).toBe(before.rows[2])
    expect(next.rows[2].cells).toEqual({ upper: { source: 'иск.кожа', value: '', status: 'ask' } })
  })

  it('нет таких строк — ничего не меняется', () => {
    const before = data()
    const next = applyToRows(before, 'upper', [99], 'Текстиль')
    next.rows.forEach((row, index) => expect(row).toBe(before.rows[index]))
  })

  it('не мутирует исходный объект', () => {
    const before = data()
    const copy = structuredClone(before)
    const next = applyToRows(before, 'upper', [2, 3, 4], 'Натуральная кожа')
    expect(before).toEqual(copy)
    expect(next).not.toBe(before)
    expect(next.rows).not.toBe(before.rows)
  })
})

describe('toClipboardText', () => {
  it('заголовки первой строкой, значения в порядке полей, ячейки через табуляцию, строки через \r\n и в конце', () => {
    const table = result([
      { lining: cell('', 'Текстиль', 'ok'), brand: cell('Nike', 'Nike', 'ok'), article: cell('A-1', 'A-1', 'ok'), upper: cell('кожа', 'Натуральная кожа', 'fixed') },
      // Табуляция и переводы строки внутри значения — пробел; нет ячейки или пустое значение — пустая ячейка.
      { brand: cell('', '', 'ask'), article: cell('', 'A\t2\nB\r\nC\rD', 'fixed'), lining: cell('', '', 'ask') },
    ])
    expect(toClipboardText(table)).toBe(
      'Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\n' +
      'Nike\tA-1\tНатуральная кожа\tТекстиль\r\n' +
      '\tA 2 B C D\t\t\r\n')
  })

  it('без строк — только заголовки', () => {
    expect(toClipboardText(result([]))).toBe('Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\n')
  })
})

describe('recountRow', () => {
  // Строка с коробками, парами в коробке и итого (значение = текст из файла, статус ok) и брендом.
  const counts = (boxes: string, pairs: string, total: string): MarkingRow => ({ sourceRow: 2, cells: {
    brand: cell('Nike', 'Nike', 'ok'), boxes: cell(boxes, boxes, 'ok'), pairsPerBox: cell(pairs, pairs, 'ok'), totalPairs: cell(total, total, 'ok'),
  } })
  const byBoxes = 'посчитано: коробок × пар в коробке'
  const byTotal = 'посчитано: итого ÷ коробок'

  it.each([
    ['коробки → итого', 'boxes', '10', '12', '', 'totalPairs', '120', byBoxes],
    ['пары в коробке → итого (прежнее итого заменяется)', 'pairsPerBox', '10', '12', '99', 'totalPairs', '120', byBoxes],
    ['итого → пары в коробке, делится нацело', 'totalPairs', '10', '', '120', 'pairsPerBox', '12', byTotal],
    ['итого → пары в коробке (прежнее заменяется)', 'totalPairs', '4', '5', '120', 'pairsPerBox', '30', byTotal],
    ['пробелы внутри и по краям числа', 'boxes', ' 1 200 ', '2', '', 'totalPairs', '2400', byBoxes],
    ['миллион — ещё число', 'boxes', '1000000', '1', '', 'totalPairs', '1000000', byBoxes],
    ['коробки при пустых парах в коробке → пары в коробке, делится нацело', 'boxes', '10', '', '120', 'pairsPerBox', '12', byTotal],
    ['коробки при парах в коробке не числом → пары в коробке', 'boxes', '10', '12 пар', '120', 'pairsPerBox', '12', byTotal],
    ['коробки при заполненных парах — итого важнее пар (прежнее итого заменяется)', 'boxes', '10', '5', '120', 'totalPairs', '50', byBoxes],
  ])('%s', (_, edited, boxes, pairs, total, key, value, note) => {
    const before = counts(boxes, pairs, total)
    const next = recountRow(before, edited)
    expect(next.cells[key]).toEqual({ source: before.cells[key].source, value, status: 'fixed', by: 'расчёт', note })
    // Остальные ячейки — те же объекты, исходная строка не мутирована.
    expect(next.cells.brand).toBe(before.cells.brand)
    expect(next.cells.boxes).toBe(before.cells.boxes)
    expect(before.cells[key].value).toBe(key === 'totalPairs' ? total : pairs)
    expect(next.sourceRow).toBe(2)
  })

  it.each([
    ['итого не делится на коробки', 'totalPairs', '10', '', '125', 'итого 125 не делится на 10 коробок'],
    ['коробки при пустых парах, итого не делится', 'boxes', '10', '', '125', 'итого 125 не делится на 10 коробок'],
    ['коробки при парах не числом, итого не делится', 'boxes', '10', '12 пар', '125', 'итого 125 не делится на 10 коробок'],
    ['2 коробки', 'totalPairs', '2', '', '7', 'итого 7 не делится на 2 коробки'],
    ['21 коробка, прежние пары в коробке остаются', 'totalPairs', '21', '5', '43', 'итого 43 не делится на 21 коробку'],
    ['11 коробок', 'totalPairs', '11', '', '23', 'итого 23 не делится на 11 коробок'],
  ])('итого не делится — итого под вопросом, значение прежнее, пары в коробке не трогаются: %s', (_, edited, boxes, pairs, total, note) => {
    const before = counts(boxes, pairs, total)
    const next = recountRow(before, edited)
    expect(next.cells.totalPairs).toEqual({ source: total, value: total, status: 'ask', note })
    expect('by' in next.cells.totalPairs).toBe(false)
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
    expect(next.cells.boxes).toBe(before.cells.boxes)
    expect(before.cells.totalPairs.status).toBe('ok')
  })

  it('итого не делится — у итого снимается «кто решил», текст из файла и варианты остаются', () => {
    const before: MarkingRow = { sourceRow: 3, cells: {
      boxes: cell('21', '21', 'ok'),
      pairsPerBox: cell('5 пар', '5', 'fixed', { by: BY_HUMAN, options: ['5'], note: 'старое' }),
      totalPairs: cell('43 пары', '43', 'fixed', { by: BY_HUMAN, options: ['43'], note: 'старое' }),
    } }
    const next = recountRow(before, 'totalPairs')
    expect(next.cells.totalPairs).toEqual({ source: '43 пары', value: '43', status: 'ask', options: ['43'], note: 'итого 43 не делится на 21 коробку' })
    expect('by' in next.cells.totalPairs).toBe(false)
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
  })

  it('вопрос на итого снимается, когда коробки стали делителем: пары пересчитаны, итого fixed без пояснения, «кто решил» прежний', () => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '12', 'fixed', { by: BY_CALC, note: byTotal }),
      totalPairs: cell('', '125', 'ask', { by: BY_HUMAN, note: 'итого 125 не делится на 10 коробок' }),
    } }
    const next = applyEdit(before, 'boxes', '5')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '25', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '125', status: 'fixed', by: 'человек' })
    expect('note' in next.cells.totalPairs).toBe(false)
  })

  it('вопрос сервера на итого снимается: коробки при пустых парах делят итого нацело', () => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '', 'ok'),
      totalPairs: cell('125', '125', 'ask', { note: 'коробок 10 × пар в коробке 12 = 120, а итого 125' }),
    } }
    const next = applyEdit(before, 'boxes', '5')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '25', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '125', value: '125', status: 'fixed' })
    expect('note' in next.cells.totalPairs).toBe(false)
    expect(next.cells.totalPairs.by).toBeUndefined()
  })

  it.each([
    ['коробки не число («10 кор.»)', 'boxes', '10 кор.', '12', ''],
    ['коробки с запятой («1,200»)', 'boxes', '1,200', '12', ''],
    ['коробки отрицательные', 'boxes', '-10', '12', ''],
    ['коробки пустые', 'pairsPerBox', '', '12', ''],
    ['пары в коробке пустые', 'boxes', '10', '', ''],
    ['пары в коробке не число', 'boxes', '10', '12 пар', ''],
    ['коробок больше миллиона — не число', 'boxes', '1000001', '1', ''],
    ['ноль коробок', 'totalPairs', '0', '', '120'],
    ['итого пустое', 'totalPairs', '10', '', ''],
    ['итого ноль', 'totalPairs', '10', '', '0'],
    ['посчитанное итого уже такое же', 'pairsPerBox', '10', '12', '120'],
    ['посчитанные пары в коробке уже такие же', 'totalPairs', '10', '12', '120'],
    ['правка другого поля', 'brand', '10', '12', ''],
  ])('нечего менять — та же строка: %s', (_, edited, boxes, pairs, total) => {
    const before = counts(boxes, pairs, total)
    expect(recountRow(before, edited)).toBe(before)
  })

  it('совпадение не перекрашивает ячейку: статус ok остаётся', () => {
    const before = counts('10', '12', '120')
    expect(recountRow(before, 'boxes').cells.totalPairs).toEqual({ source: '120', value: '120', status: 'ok' })
  })

  it('вопрос (ask) с уже совпадающим значением снимается: коробок × пар сошлось с итого', () => {
    // Сервер: итого 100 под вопросом «коробок × пар ≠ итого»; человек поставил 10 пар в коробке — 10 × 10 = 100.
    const before: MarkingRow = { sourceRow: 4, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('12', '10', 'fixed', { by: BY_HUMAN }),
      totalPairs: cell('100', '100', 'ask', { note: 'коробок × пар ≠ итого' }),
    } }
    const next = recountRow(before, 'pairsPerBox')
    expect(next).not.toBe(before)
    expect(next.cells.totalPairs).toEqual({ source: '100', value: '100', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
    expect(before.cells.totalPairs.status).toBe('ask')
  })

  it('нет ячейки, куда считать, — та же строка', () => {
    const noTotal: MarkingRow = { sourceRow: 2, cells: { boxes: cell('10', '10', 'ok'), pairsPerBox: cell('12', '12', 'ok') } }
    expect(recountRow(noTotal, 'boxes')).toBe(noTotal)
    const noPairs: MarkingRow = { sourceRow: 2, cells: { boxes: cell('10', '10', 'ok'), totalPairs: cell('120', '120', 'ok') } }
    expect(recountRow(noPairs, 'totalPairs')).toBe(noPairs)
  })

  it('вопрос (ask) в посчитанной ячейке перезаписывается; текст из файла и варианты сохраняются', () => {
    const before: MarkingRow = { sourceRow: 7, cells: {
      boxes: cell('10', '10', 'fixed', { by: BY_HUMAN }),
      pairsPerBox: cell('12', '12', 'ok'),
      totalPairs: cell('120 пар', '', 'ask', { options: ['120'], note: 'не сходится' }),
    } }
    const next = recountRow(before, 'boxes')
    expect(next.cells.totalPairs).toEqual({ source: '120 пар', value: '120', status: 'fixed', by: BY_CALC, note: 'посчитано: коробок × пар в коробке', options: ['120'] })
    expect(BY_CALC).toBe('расчёт')
    expect(next.sourceRow).toBe(7)
    expect(before.cells.totalPairs).toEqual({ source: '120 пар', value: '', status: 'ask', options: ['120'], note: 'не сходится' })
  })

  // Итого посчитано из 10 коробок × 12 пар; текст из файла и варианты у итого — свои.
  const calculated = (): MarkingRow => ({ sourceRow: 5, cells: {
    boxes: cell('10', '10', 'ok'),
    pairsPerBox: cell('12', '12', 'ok'),
    totalPairs: cell('120 пар', '120', 'fixed', { by: BY_CALC, note: byBoxes, options: ['120'] }),
  } })

  it.each([
    ['коробки очищены', 'boxes'],
    ['пары в коробке очищены', 'pairsPerBox'],
  ])('%s — посчитанное итого очищается: без «кто решил» и пояснения, текст из файла и варианты остаются', (_, edited) => {
    const before = calculated()
    const next = recountRow({ ...before, cells: { ...before.cells, [edited]: cell(before.cells[edited].source, '', 'fixed', { by: BY_HUMAN }) } }, edited)
    expect(next.cells.totalPairs).toEqual({ source: '120 пар', value: '', status: 'ok', options: ['120'] })
    expect('by' in next.cells.totalPairs).toBe(false)
    expect('note' in next.cells.totalPairs).toBe(false)
    expect(before.cells.totalPairs.value).toBe('120')
  })

  it('коробки не числом — посчитанное итого тоже очищается', () => {
    const before = calculated()
    const next = recountRow({ ...before, cells: { ...before.cells, boxes: cell('10', '10 кор.', 'fixed', { by: BY_HUMAN }) } }, 'boxes')
    expect(next.cells.totalPairs).toEqual({ source: '120 пар', value: '', status: 'ok', options: ['120'] })
  })

  it.each([
    ['вписанное человеком', cell('120', '120', 'fixed', { by: BY_HUMAN })],
    ['из файла', cell('120', '120', 'ok')],
  ])('коробки очищены — итого %s не трогается', (_, total) => {
    const before: MarkingRow = { sourceRow: 5, cells: { boxes: cell('10', '', 'fixed', { by: BY_HUMAN }), pairsPerBox: cell('12', '12', 'ok'), totalPairs: total } }
    expect(recountRow(before, 'boxes')).toBe(before)
  })

  // Пары в коробке посчитаны из итого человека (120 ÷ 10).
  const fromTotal = (total = cell('', '120', 'fixed', { by: BY_HUMAN })): MarkingRow => ({ sourceRow: 6, cells: {
    boxes: cell('10', '10', 'ok'),
    pairsPerBox: cell('', '12', 'fixed', { by: BY_CALC, note: byTotal }),
    totalPairs: total,
  } })

  it('коробки при посчитанных парах и итого человека — пары пересчитываются из итого, итого не трогается', () => {
    const before = fromTotal()
    const next = applyEdit(before, 'boxes', '12')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '10', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toBe(before.cells.totalPairs)
  })

  it('коробки при посчитанных парах и итого человека, не делится — итого под вопросом, пары не трогаются', () => {
    const before = fromTotal()
    const next = applyEdit(before, 'boxes', '7')
    expect(next.cells.totalPairs).toEqual({ source: '', value: '120', status: 'ask', note: 'итого 120 не делится на 7 коробок' })
    expect('by' in next.cells.totalPairs).toBe(false)
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '12', status: 'fixed', by: 'расчёт', note: byTotal })
  })

  it('коробки очищены — посчитанные пары и посчитанное итого очищаются оба', () => {
    const before = fromTotal(cell('120 пар', '120', 'fixed', { by: BY_CALC, note: byBoxes, options: ['120'] }))
    const next = applyEdit(before, 'boxes', '')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '', status: 'ok' })
    expect(next.cells.totalPairs).toEqual({ source: '120 пар', value: '', status: 'ok', options: ['120'] })
    for (const key of ['pairsPerBox', 'totalPairs']) {
      expect('by' in next.cells[key]).toBe(false)
      expect('note' in next.cells[key]).toBe(false)
    }
  })

  it.each([
    ['коробки очищены', ''],
    ['коробки не числом («10 кор.»)', '10 кор.'],
  ])('%s — посчитанные из итого пары очищаются, итого человека не трогается', (_, boxes) => {
    const before = fromTotal()
    const next = applyEdit(before, 'boxes', boxes)
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '', status: 'ok' })
    expect('by' in next.cells.pairsPerBox).toBe(false)
    expect('note' in next.cells.pairsPerBox).toBe(false)
    expect(next.cells.totalPairs).toBe(before.cells.totalPairs)
  })

  it('коробки очищены, пары и итого вписаны человеком — та же строка', () => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '', 'fixed', { by: BY_HUMAN }),
      pairsPerBox: cell('', '12', 'fixed', { by: BY_HUMAN }),
      totalPairs: cell('', '120', 'fixed', { by: BY_HUMAN }),
    } }
    expect(recountRow(before, 'boxes')).toBe(before)
  })

  it('коробки при посчитанных парах и посчитанном итого — итого пересчитывается из коробок × пар', () => {
    const next = applyEdit(fromTotal(cell('', '120', 'fixed', { by: BY_CALC, note: byBoxes })), 'boxes', '12')
    expect(next.cells.totalPairs).toEqual({ source: '', value: '144', status: 'fixed', by: 'расчёт', note: byBoxes })
    expect(next.cells.pairsPerBox.value).toBe('12')
  })

  it('коробки при посчитанных парах и пустом итого человека — итого считается из коробок × пар', () => {
    const next = applyEdit(fromTotal(cell('', '', 'fixed', { by: BY_HUMAN })), 'boxes', '12')
    expect(next.cells.totalPairs).toEqual({ source: '', value: '144', status: 'fixed', by: 'расчёт', note: byBoxes })
    expect(next.cells.pairsPerBox.value).toBe('12')
  })
})

describe('applyEdit', () => {
  it('ставит значение, fixed и «человек»; текст из файла, варианты и пояснение остаются; остальное — те же объекты', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { brand: cell('nike', '', 'ask', { options: ['Nike'], note: 'не узнали' }), article: cell('A-1', 'A-1', 'ok') } }
    const copy = structuredClone(before)
    const next = applyEdit(before, 'brand', 'Nike')
    expect(next.cells.brand).toEqual({ source: 'nike', value: 'Nike', status: 'fixed', by: 'человек', options: ['Nike'], note: 'не узнали' })
    expect(next.cells.article).toBe(before.cells.article)
    expect(next.sourceRow).toBe(2)
    expect(before).toEqual(copy)
  })

  it('кто решил — из параметра', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { brand: cell('nike', '', 'ask') } }
    expect(applyEdit(before, 'brand', 'Nike', 'claude').cells.brand).toEqual({ source: 'nike', value: 'Nike', status: 'fixed', by: 'claude' })
  })

  it('нет такой ячейки — та же строка', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { brand: cell('nike', '', 'ask') } }
    expect(applyEdit(before, 'upper', 'Текстиль')).toBe(before)
  })

  it('правка количества пересчитывает соседнее: 10 коробок × 12 пар → итого 120', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { boxes: cell('', '', 'ask'), pairsPerBox: cell('12', '12', 'ok'), totalPairs: cell('', '', 'ok') } }
    const next = applyEdit(before, 'boxes', '10')
    expect(next.cells.boxes).toEqual({ source: '', value: '10', status: 'fixed', by: 'человек' })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
  })
})

describe('пересчёт количеств при ответе', () => {
  const quantities = () => result([
    { boxes: cell('десять', '', 'ask'), pairsPerBox: cell('12', '12', 'ok'), totalPairs: cell('', '', 'ok') },
    { boxes: cell('Десять', '', 'ask'), pairsPerBox: cell('6', '6', 'ok'), totalPairs: cell('', '', 'ok') },
  ])

  it('applyDecision: итого пересчитано во всех строках с этим ответом', () => {
    const next = applyDecision(quantities(), 'boxes', 'десять', '', '10')
    expect(next.rows.map((row) => [row.cells.boxes.value, row.cells.totalPairs.value, row.cells.totalPairs.by])).toEqual([['10', '120', 'расчёт'], ['10', '60', 'расчёт']])
  })

  it('applyToRows: итого пересчитано только в выбранной строке', () => {
    const before = quantities()
    const next = applyToRows(before, 'boxes', [2], '10')
    expect(next.rows[0].cells.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
    expect(next.rows[1]).toBe(before.rows[1])
  })
})
