import { describe, expect, it } from 'vitest'
import { MarkingCell, MarkingResult } from './markingApi'
import { applyDecision, applyToRows, BY_HUMAN, countStatuses, sameCells, selectOptions, sourceCells, toClipboardText } from './markingGroups'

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
