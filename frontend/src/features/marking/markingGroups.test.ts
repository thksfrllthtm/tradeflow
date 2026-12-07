import { describe, expect, it } from 'vitest'
import { MarkingCell, MarkingResult, MarkingRow } from './markingApi'
import { applyDecision, applyEdit, applyToRows, askByField, AskGroup, askGroups, BY_CALC, canRemember, clearToAsk, fillRows, filterOptions, initialFields, matchesColumnFilter, nextGroup, RowFilter, BY_HUMAN, countStatuses, groupRemarks, humanValues, isGreenFix, mergeRuleCells, nextAsk, recountRow, rememberFits, remarkCells, remarkRowSet, rowMatches, sameCells, scopeRows, selectOptions, sourceCells, stepAsk, toClipboardText } from './markingGroups'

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
  it('считает исправления (без автора — auto), ai и ask по всем ячейкам, ok не считает', () => {
    const counts = result([
      { brand: cell('a', 'a', 'ok'), upper: cell('b', 'b', 'fixed'), lining: cell('c', '', 'ask'), article: cell('d', 'd', 'ask') },
      { brand: cell('a', 'a', 'ai'), upper: cell('b', 'b', 'fixed'), lining: cell('c', 'c', 'ok') },
    ])
    expect(countStatuses(counts)).toEqual({ human: 0, auto: 2, ai: 1, ask: 2 })
  })

  it('human — человек и расчёт; auto — решение, пустой by, без by и прочие авторы', () => {
    const counts = result([
      { brand: cell('a', 'b', 'fixed', { by: 'человек' }), upper: cell('b', 'c', 'fixed', { by: 'решение', note: 'по прошлому решению' }), lining: cell('c', 'd', 'fixed', { by: '' }), article: cell('d', '5', 'fixed', { by: 'расчёт' }) },
      { brand: cell('a', 'b', 'fixed'), upper: cell('b', 'c', 'ai', { by: 'DeepSeek' }), lining: cell('c', '', 'ask'), article: cell('d', 'e', 'fixed', { by: 'DeepSeek' }) },
      { brand: cell('a', 'a', 'ok', { by: 'человек' }), upper: cell('b', '', 'ask', { by: 'человек' }), lining: cell('c', 'c', 'ai') },
    ])
    expect(countStatuses(counts)).toEqual({ human: 2, auto: 4, ai: 2, ask: 2 })
  })

  it('пустой результат — нули', () => {
    expect(countStatuses(result([]))).toEqual({ human: 0, auto: 0, ai: 0, ask: 0 })
  })
})

describe('selectOptions', () => {
  it('сначала предложенные в их порядке, потом остальные по алфавиту, без повторов', () => {
    expect(selectOptions(['Текстиль', 'Искусственная кожа'], ['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Войлок']))
      .toEqual(['Текстиль', 'Искусственная кожа', 'Войлок', 'Натуральная кожа'])
    expect(selectOptions(['Nike', 'Nike'], ['24PFM', 'Nike'])).toEqual(['Nike', '24PFM'])
  })

  it('список сайта — по русскому алфавиту, предложенные сверху и ниже не повторяются', () => {
    const site = ['Текстиль', 'Замша', 'Велюр', 'Нубук', 'Микрофибра', 'Замша', 'Натуральная кожа', 'Ёлочка', 'Искусственная кожа']
    expect(selectOptions([], site)).toEqual(['Велюр', 'Ёлочка', 'Замша', 'Искусственная кожа', 'Микрофибра', 'Натуральная кожа', 'Нубук', 'Текстиль'])
    expect(selectOptions(['Нубук', 'Велюр'], site)).toEqual(['Нубук', 'Велюр', 'Ёлочка', 'Замша', 'Искусственная кожа', 'Микрофибра', 'Натуральная кожа', 'Текстиль'])
  })

  it('работает без предложенных и без списка', () => {
    expect(selectOptions(undefined, ['b', 'a'])).toEqual(['a', 'b'])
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

describe('scopeRows', () => {
  // data(): «Материал верха» есть во всех строках 2–6, пусто в 2–4; подкладка — только в строках 2 и 3; артикул — в строке 2.
  it('cell — только открытая ячейка', () => {
    expect(scopeRows(data(), 'upper', 1, 'cell')).toEqual([3])
    expect(scopeRows(data(), 'article', 0, 'cell')).toEqual([2])
  })

  it('same — тот же текст из файла (регистр, пробелы) и то же значение, как applyDecision', () => {
    expect(scopeRows(data(), 'upper', 0, 'same')).toEqual([2, 3])
    expect(scopeRows(data(), 'upper', 1, 'same')).toEqual([2, 3])
    // «иск.кожа» без пробела — один такой; словарное значение — одно такое.
    expect(scopeRows(data(), 'upper', 2, 'same')).toEqual([4])
    expect(scopeRows(data(), 'upper', 3, 'same')).toEqual([5])
  })

  it('empty — все пустые ячейки поля (и из пробелов) плюс открытая, даже заполненная', () => {
    expect(scopeRows(data(), 'upper', 0, 'empty')).toEqual([2, 3, 4])
    expect(scopeRows(data(), 'upper', 4, 'empty')).toEqual([2, 3, 4, 6])
    const spaces = result([{ upper: cell('a', 'Текстиль', 'ok') }, { upper: cell('b', '  ', 'ask') }, { upper: cell('c', 'Шёлк', 'ok') }])
    expect(scopeRows(spaces, 'upper', 0, 'empty')).toEqual([2, 3])
  })

  it('empty у поля правила (rule) — только пустые вопросы плюс открытая; пустая ok-ячейка (ждёт данных строки) не попадает', () => {
    const table = { ...result([
      { document: cell('', '', 'ask') }, { document: cell('', '', 'ok') }, { document: cell('', '', 'ask') },
      { document: cell('', 'ЕАЭС RU Д-1', 'ok', { by: 'правило' }) }, { document: cell('', '36–37: 1; 40–45: ?', 'ask') },
    ]), fields: [...fields, { key: 'document', title: 'Документ соответствия', rule: true }] }
    expect(scopeRows(table, 'document', 0, 'empty')).toEqual([2, 4])
    expect(scopeRows(table, 'document', 1, 'empty')).toEqual([2, 3, 4])
  })

  it('all — все строки с ячейкой поля, строки без неё пропускаются', () => {
    expect(scopeRows(data(), 'upper', 2, 'all')).toEqual([2, 3, 4, 5, 6])
    expect(scopeRows(data(), 'lining', 0, 'all')).toEqual([2, 3])
    expect(scopeRows(data(), 'lining', 1, 'empty')).toEqual([2, 3])
  })

  it('у открытой строки нет ячейки поля — её в ответе нет', () => {
    expect(scopeRows(data(), 'lining', 2, 'cell')).toEqual([])
    expect(scopeRows(data(), 'lining', 2, 'same')).toEqual([])
    expect(scopeRows(data(), 'lining', 2, 'empty')).toEqual([2])
    expect(scopeRows(data(), 'lining', 2, 'all')).toEqual([2, 3])
  })

  it('строки файла не повторяются', () => {
    const twice: MarkingResult = { ...result([]), rows: [{ sourceRow: 7, cells: { upper: cell('', '', 'ask') } }, { sourceRow: 7, cells: { upper: cell('', '', 'ask') } }] }
    expect(scopeRows(twice, 'upper', 0, 'all')).toEqual([7])
  })
})

describe('askByField', () => {
  it('число вопросов по полям в порядке полей, поля без вопросов пропускаются', () => {
    expect(askByField(data())).toEqual([{ key: 'upper', count: 3 }, { key: 'lining', count: 1 }])
    // Порядок — по полям, а не по первой встрече в строках.
    const order = result([{ lining: cell('', '', 'ask') }, { brand: cell('', '', 'ask'), upper: cell('', 'Текстиль', 'ok') }])
    expect(askByField(order)).toEqual([{ key: 'brand', count: 1 }, { key: 'lining', count: 1 }])
  })

  it('вопросов нет — пусто', () => {
    expect(askByField(result([{ upper: cell('a', 'Текстиль', 'fixed') }]))).toEqual([])
    expect(askByField(result([]))).toEqual([])
  })
})

describe('nextAsk', () => {
  // Вопросы data() в порядке чтения: строка 0 — верх, подкладка; строка 1 — верх; строка 2 — верх.
  it('без from — первый вопрос таблицы', () => {
    expect(nextAsk(data(), null)).toEqual({ index: 0, key: 'upper' })
  })

  it('после from — следующий в строке по порядку полей, потом в следующих строках', () => {
    expect(nextAsk(data(), { index: 0, key: 'upper' })).toEqual({ index: 0, key: 'lining' })
    expect(nextAsk(data(), { index: 0, key: 'lining' })).toEqual({ index: 1, key: 'upper' })
    // from — не вопрос и поле раньше вопроса в той же строке.
    expect(nextAsk(data(), { index: 1, key: 'brand' })).toEqual({ index: 1, key: 'upper' })
    expect(nextAsk(data(), { index: 1, key: 'upper' })).toEqual({ index: 2, key: 'upper' })
  })

  it('после последнего — по кругу на первый', () => {
    expect(nextAsk(data(), { index: 2, key: 'upper' })).toEqual({ index: 0, key: 'upper' })
    expect(nextAsk(data(), { index: 4, key: 'upper' })).toEqual({ index: 0, key: 'upper' })
  })

  it('field — только в этом поле', () => {
    expect(nextAsk(data(), null, 'lining')).toEqual({ index: 0, key: 'lining' })
    expect(nextAsk(data(), { index: 0, key: 'upper' }, 'upper')).toEqual({ index: 1, key: 'upper' })
    expect(nextAsk(data(), null, 'brand')).toBeNull()
  })

  it('единственный вопрос — сама from', () => {
    expect(nextAsk(data(), { index: 0, key: 'lining' }, 'lining')).toEqual({ index: 0, key: 'lining' })
    const one = result([{ upper: cell('a', 'Текстиль', 'ok') }, { brand: cell('', '', 'ask') }])
    expect(nextAsk(one, { index: 1, key: 'brand' })).toEqual({ index: 1, key: 'brand' })
  })

  it('вопросов нет — null', () => {
    expect(nextAsk(result([{ upper: cell('a', 'Текстиль', 'fixed') }]), null)).toBeNull()
    expect(nextAsk(result([{ upper: cell('a', 'Текстиль', 'ai') }]), { index: 0, key: 'upper' })).toBeNull()
    expect(nextAsk(result([]), null)).toBeNull()
  })
})

describe('stepAsk', () => {
  // Вопросы data() по столбцам (brand, article, upper, lining): верх строк 0, 1, 2; подкладка строки 0.
  it('F8 (1): ниже в том же столбце, потом первый вопрос следующего столбца с вопросами', () => {
    expect(stepAsk(data(), { index: 0, key: 'upper' }, 1)).toEqual({ index: 1, key: 'upper' })
    expect(stepAsk(data(), { index: 1, key: 'upper' }, 1)).toEqual({ index: 2, key: 'upper' })
    // Строка 0 подкладки выше строки 2 верха — но столбец следующий, туда и переход.
    expect(stepAsk(data(), { index: 2, key: 'upper' }, 1)).toEqual({ index: 0, key: 'lining' })
    // from — не вопрос: ниже в его столбце или в следующих столбцах.
    expect(stepAsk(data(), { index: 3, key: 'upper' }, 1)).toEqual({ index: 0, key: 'lining' })
    expect(stepAsk(data(), { index: 4, key: 'brand' }, 1)).toEqual({ index: 0, key: 'upper' })
  })

  it('Shift+F8 (-1): выше в том же столбце, потом последний вопрос предыдущего столбца с вопросами', () => {
    expect(stepAsk(data(), { index: 2, key: 'upper' }, -1)).toEqual({ index: 1, key: 'upper' })
    expect(stepAsk(data(), { index: 0, key: 'lining' }, -1)).toEqual({ index: 2, key: 'upper' })
    expect(stepAsk(data(), { index: 4, key: 'lining' }, -1)).toEqual({ index: 0, key: 'lining' })
  })

  it('по кругу: после последнего — первый, перед первым — последний', () => {
    expect(stepAsk(data(), { index: 0, key: 'lining' }, 1)).toEqual({ index: 0, key: 'upper' })
    expect(stepAsk(data(), { index: 0, key: 'upper' }, -1)).toEqual({ index: 0, key: 'lining' })
    expect(stepAsk(data(), { index: 0, key: 'brand' }, -1)).toEqual({ index: 0, key: 'lining' })
  })

  it('единственный вопрос — сама from в обе стороны', () => {
    const one = result([{ upper: cell('a', 'Текстиль', 'ok') }, { lining: cell('', '', 'ask') }])
    expect(stepAsk(one, { index: 1, key: 'lining' }, 1)).toEqual({ index: 1, key: 'lining' })
    expect(stepAsk(one, { index: 1, key: 'lining' }, -1)).toEqual({ index: 1, key: 'lining' })
  })

  it('без from — первый вопрос первого столбца с вопросами (в обе стороны)', () => {
    expect(stepAsk(data(), null, 1)).toEqual({ index: 0, key: 'upper' })
    expect(stepAsk(data(), null, -1)).toEqual({ index: 0, key: 'upper' })
    // Первый вопрос по строкам — подкладка строки 0, но первый столбец с вопросами — верх (строка 1).
    const rows = result([{ lining: cell('', '', 'ask') }, { upper: cell('', '', 'ask') }])
    expect(stepAsk(rows, null, 1)).toEqual({ index: 1, key: 'upper' })
  })

  it('вопросов нет — null', () => {
    expect(stepAsk(result([{ upper: cell('a', 'Текстиль', 'fixed') }]), null, 1)).toBeNull()
    expect(stepAsk(result([{ upper: cell('a', 'Текстиль', 'ai') }]), { index: 0, key: 'upper' }, -1)).toBeNull()
    expect(stepAsk(result([]), null, 1)).toBeNull()
  })
})

describe('rowMatches', () => {
  const row = (cells: Record<string, MarkingCell>): MarkingRow => ({ sourceRow: 2, cells })

  it('replaced — есть ячейка с непустым was (ИИ заменил по фото); правка человека его убирает', () => {
    const replaced = row({ kind: cell('туфли', 'Ботинки', 'ai', { by: 'claude · фото', was: 'Туфли' }) })
    expect(rowMatches(replaced, 'replaced')).toBe(true)
    expect(rowMatches(row({ kind: cell('туфли', 'Туфли', 'ai', { by: 'claude', was: '' }) }), 'replaced')).toBe(false)
    expect(rowMatches(applyEdit(replaced, 'kind', 'Кроссовки'), 'replaced')).toBe(false)
  })

  it('all — любая строка; ask, ai — есть ячейка с таким статусом; fixed — есть правка человека', () => {
    const aiRow = row({ brand: cell('a', 'a', 'ok'), upper: cell('b', 'Текстиль', 'ai', { by: 'claude' }) })
    expect(['all', 'ask', 'fixed', 'ai'].map((filter) => rowMatches(aiRow, filter as RowFilter))).toEqual([true, false, false, true])
    const mixed = row({ brand: cell('a', '', 'ask'), upper: cell('b', 'Текстиль', 'fixed', { by: BY_HUMAN }) })
    expect(['all', 'ask', 'fixed', 'ai'].map((filter) => rowMatches(mixed, filter as RowFilter))).toEqual([true, true, true, false])
  })

  it('fixed: только словарь (без by), пустой by или «решение» — нет; человек или расчёт — да', () => {
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed') }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed', { by: '' }) }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed', { by: 'решение', note: 'по прошлому решению' }) }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed'), lining: cell('c', 'Текстиль', 'fixed', { by: 'решение' }) }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed'), lining: cell('c', 'Текстиль', 'fixed', { by: 'человек' }) }), 'fixed')).toBe(true)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed', { by: 'решение' }), article: cell('', '120', 'fixed', { by: 'расчёт' }) }), 'fixed')).toBe(true)
    // «человек» у не исправленной ячейки — не правка.
    expect(rowMatches(row({ upper: cell('b', '', 'ask', { by: 'человек' }) }), 'fixed')).toBe(false)
  })

  it('строка только с ok или без ячеек подходит лишь под all', () => {
    for (const plain of [row({ brand: cell('a', 'a', 'ok') }), row({})]) {
      expect(rowMatches(plain, 'all')).toBe(true)
      expect(rowMatches(plain, 'ask')).toBe(false)
      expect(rowMatches(plain, 'fixed')).toBe(false)
      expect(rowMatches(plain, 'ai')).toBe(false)
    }
  })

  it('remark — только строки из набора строк с замечаниями; без набора — никакая', () => {
    const asked = row({ brand: cell('a', '', 'ask') })
    expect(rowMatches(asked, 'remark', new Set([2, 5]))).toBe(true)
    expect(rowMatches(asked, 'remark', new Set([3]))).toBe(false)
    expect(rowMatches(asked, 'remark', new Set())).toBe(false)
    expect(rowMatches(asked, 'remark')).toBe(false)
    // Набор строк на остальные фильтры не влияет.
    expect(rowMatches(asked, 'all', new Set())).toBe(true)
    expect(rowMatches(asked, 'ask', new Set())).toBe(true)
    expect(rowMatches(row({ brand: cell('a', 'a', 'ok') }), 'fixed', new Set([2]))).toBe(false)
  })
})

describe('groupRemarks', () => {
  // data(): строки 2–6; верх: '', '', '', 'Искусственная кожа', 'Текстиль'; подкладка: '' (2), 'Текстиль' (3).
  it('одинаковые поле, текущее значение и предложение — одна группа; строки по порядку таблицы без повторов, тексты без повторов', () => {
    const groups = groupRemarks(data(), [
      { rows: [4, 2], field: 'upper', text: 'Пусто', suggestion: 'Текстиль' },
      { rows: [3, 2], field: 'upper', text: 'Пусто', suggestion: 'Текстиль', byPhoto: true },
      { rows: [3], field: 'upper', text: 'Не указано', suggestion: 'Текстиль' },
    ])
    expect(groups).toEqual([{
      key: expect.any(String), field: 'upper', value: '', suggestion: 'Текстиль',
      rows: [2, 3, 4], texts: ['Пусто', 'Не указано'], byPhoto: true, indexes: [0, 1, 2],
    }])
  })

  it('разные предложения, значения или поля — разные группы в порядке первого замечания', () => {
    const groups = groupRemarks(data(), [
      { rows: [2], field: 'upper', text: 'a', suggestion: 'Текстиль' },
      { rows: [3], field: 'upper', text: 'b', suggestion: 'Натуральная кожа' },
      { rows: [6], field: 'upper', text: 'c', suggestion: 'Текстиль' },
      { rows: [4], field: 'upper', text: 'd' },
      { rows: [2], field: 'lining', text: 'e', suggestion: 'Текстиль' },
      { rows: [4], field: 'upper', text: 'f', suggestion: 'Текстиль' },
    ])
    expect(groups.map(({ field, value, suggestion, rows, texts, byPhoto, indexes }) => ({ field, value, suggestion, rows, texts, byPhoto, indexes }))).toEqual([
      { field: 'upper', value: '', suggestion: 'Текстиль', rows: [2, 4], texts: ['a', 'f'], byPhoto: false, indexes: [0, 5] },
      { field: 'upper', value: '', suggestion: 'Натуральная кожа', rows: [3], texts: ['b'], byPhoto: false, indexes: [1] },
      // Значение — у первой строки замечания: «Текстиль» в строке 6.
      { field: 'upper', value: 'Текстиль', suggestion: 'Текстиль', rows: [6], texts: ['c'], byPhoto: false, indexes: [2] },
      { field: 'upper', value: '', suggestion: undefined, rows: [4], texts: ['d'], byPhoto: false, indexes: [3] },
      { field: 'lining', value: '', suggestion: 'Текстиль', rows: [2], texts: ['e'], byPhoto: false, indexes: [4] },
    ])
    expect(new Set(groups.map((group) => group.key)).size).toBe(5)
  })

  it('значение группы — по первой строке замечания; строки не из таблицы — в конце в порядке появления', () => {
    const groups = groupRemarks(data(), [{ rows: [5, 99, 2, 50, 99], field: 'upper', text: 'x' }])
    expect(groups).toHaveLength(1)
    expect(groups[0].value).toBe('Искусственная кожа')
    expect(groups[0].rows).toEqual([2, 5, 99, 50])
  })

  it('первой строки нет в таблице или у неё нет поля — значение пустое', () => {
    const groups = groupRemarks(data(), [
      { rows: [99, 6], field: 'upper', text: 'x' },
      { rows: [4], field: 'lining', text: 'y' },
    ])
    expect(groups.map((group) => [group.value, group.rows])).toEqual([['', [6, 99]], ['', [4]]])
  })

  it('замечаний нет — групп нет', () => {
    expect(groupRemarks(data(), [])).toEqual([])
  })
})

describe('remarkRowSet и remarkCells', () => {
  const remarks = [
    { rows: [3, 2], field: 'upper', text: 'Пусто' },
    { rows: [2], field: 'upper', text: 'Пусто' },
    { rows: [2], field: 'upper', text: 'Странно' },
    { rows: [7], field: 'lining', text: 'Нет подкладки' },
  ]

  it('remarkRowSet — все строки файла из замечаний', () => {
    expect([...remarkRowSet(remarks)].sort((a, b) => a - b)).toEqual([2, 3, 7])
    expect(remarkRowSet([]).size).toBe(0)
  })

  it('remarkCells — «строка|поле» → тексты без повторов в порядке появления', () => {
    expect(Object.fromEntries(remarkCells(remarks))).toEqual({
      '3|upper': ['Пусто'],
      '2|upper': ['Пусто', 'Странно'],
      '7|lining': ['Нет подкладки'],
    })
    expect(remarkCells([]).size).toBe(0)
  })
})

describe('isGreenFix', () => {
  it('зелёный — только исправление человеком или расчётом', () => {
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: BY_HUMAN }))).toBe(true)
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: BY_CALC }))).toBe(true)
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: 'человек' }))).toBe(true)
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: 'расчёт' }))).toBe(true)
  })

  it('словарь (by пустой или нет), ИИ и не fixed — нет', () => {
    expect(isGreenFix(cell('a', 'b', 'fixed'))).toBe(false)
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: '' }))).toBe(false)
    expect(isGreenFix(cell('a', 'b', 'fixed', { by: 'DeepSeek' }))).toBe(false)
    expect(isGreenFix(cell('a', 'b', 'ok', { by: BY_HUMAN }))).toBe(false)
    expect(isGreenFix(cell('a', 'b', 'ai', { by: BY_CALC }))).toBe(false)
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

  it('поля правила маркировок (rule) на сайт не копируются', () => {
    const table = { ...result([{ brand: cell('Nike', 'Nike', 'ok'), tnved: cell('', '36–37: 6403911100', 'ok', { by: 'правило' }) }]),
      fields: [fields[0], { key: 'tnved', title: 'ТН ВЭД по размерам', rule: true }, fields[1]] }
    expect(toClipboardText(table)).toBe('Торговая марка\tАртикул\r\nNike\t\r\n')
  })
})

describe('mergeRuleCells', () => {
  const ruleFields = [...fields, { key: 'tnved', title: 'ТН ВЭД по размерам', rule: true }, { key: 'gpc', title: 'GPC', rule: true }]
  const table = (): MarkingResult => ({ ...result([
    { brand: cell('Nike', 'Nike', 'ok'), tnved: cell('', '', 'ok'), gpc: cell('', '10001234', 'ok', { by: 'правило' }) },
    { brand: cell('Nike', 'Nike', 'ok'), tnved: cell('', '6403911100', 'fixed', { by: BY_HUMAN }) },
  ]), fields: ruleFields })

  it('ячейки полей rule — из ответа по sourceRow; остальные поля и ячейки, которых нет в ответе, не трогаются', () => {
    const before = table()
    const ask = cell('', '36–37: 6403919100; 40–45: ?', 'ask', { note: 'нет правила для 40–45' })
    const next = mergeRuleCells(before, [
      { sourceRow: 3, cells: { brand: cell('x', 'чужое', 'ok'), tnved: ask, gpc: cell('', '10005678', 'ok', { by: 'правило' }) } },
      { sourceRow: 99, cells: { tnved: cell('', 'лишняя', 'ok') } },
    ])

    expect(next).not.toBe(before)
    expect(next.rows[0]).toBe(before.rows[0])
    expect(next.rows[1].cells.brand).toBe(before.rows[1].cells.brand)
    expect(next.rows[1].cells.tnved).toEqual(ask)
    expect(next.rows[1].cells.gpc).toEqual(cell('', '10005678', 'ok', { by: 'правило' }))
  })

  it('ничего не изменилось (value, status, by, note те же) — тот же объект', () => {
    const before = table()
    expect(mergeRuleCells(before, before.rows.map((row) => ({ ...row, cells: { ...row.cells, tnved: { ...row.cells.tnved, options: ['лишнее'] } } })))).toBe(before)
    expect(mergeRuleCells(before, [])).toBe(before)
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
    expect(next.cells.totalPairs).toEqual({ source: total, value: total, status: 'ask', reason: 'boxes', note })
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
    expect(next.cells.totalPairs).toEqual({ source: '43 пары', value: '43', status: 'ask', reason: 'boxes', options: ['43'], note: 'итого 43 не делится на 21 коробку' })
    expect('by' in next.cells.totalPairs).toBe(false)
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
  })

  it('вопрос на итого снимается, когда коробки стали делителем: пары пересчитаны, итого fixed без пояснения, «кто решил» прежний', () => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '12', 'fixed', { by: BY_CALC, note: byTotal }),
      totalPairs: cell('', '125', 'ask', { by: BY_HUMAN, reason: 'boxes', note: 'итого 125 не делится на 10 коробок' }),
    } }
    const next = applyEdit(before, 'boxes', '5')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '25', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '125', status: 'fixed', by: 'человек' })
    expect('note' in next.cells.totalPairs).toBe(false)
    expect('reason' in next.cells.totalPairs).toBe(false)
  })

  it('вопрос «не делится», поставленный пересчётом, снимается следующей правкой коробок', () => {
    const asked = applyEdit(fromTotal(), 'boxes', '7')
    expect(asked.cells.totalPairs).toEqual({ source: '', value: '120', status: 'ask', reason: 'boxes', note: 'итого 120 не делится на 7 коробок' })
    const next = applyEdit(asked, 'boxes', '8')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '15', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '120', status: 'fixed' })
  })

  it('вопрос сервера на итого с причиной boxes снимается: коробки при пустых парах делят итого нацело', () => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '', 'ok'),
      totalPairs: cell('125', '125', 'ask', { reason: 'boxes', note: 'коробок 10 × пар в коробке 12 = 120, а итого 125' }),
    } }
    const next = applyEdit(before, 'boxes', '5')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '25', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '125', value: '125', status: 'fixed' })
    expect('note' in next.cells.totalPairs).toBe(false)
    expect('reason' in next.cells.totalPairs).toBe(false)
    expect(next.cells.totalPairs.by).toBeUndefined()
  })

  it.each([
    ['вопрос про размеры остаётся после правки коробок', { reason: 'sizes', note: 'размеры не сходятся с итого' }],
    ['вопрос без причины (сервер не разметил) остаётся после правки коробок', { note: 'не прочитали итого' }],
  ])('%s: пары пересчитаны, итого — прежний вопрос с прежним пояснением', (_, extra) => {
    const before: MarkingRow = { sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '', 'ok'),
      totalPairs: cell('125', '125', 'ask', extra),
    } }
    const next = applyEdit(before, 'boxes', '5')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '25', status: 'fixed', by: 'расчёт', note: byTotal })
    expect(next.cells.totalPairs).toEqual({ source: '125', value: '125', status: 'ask', ...extra })
    expect(next.cells.totalPairs).toBe(before.cells.totalPairs)
  })

  it('причина вопроса убирается: правка самой ячейки (applyEdit) и перезапись посчитанным (putCount)', () => {
    const asked = (reason: string): MarkingRow => ({ sourceRow: 6, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('12', '12', 'ok'),
      totalPairs: cell('125', '125', 'ask', { reason, note: 'итого 125 не делится на 10 коробок' }),
    } })
    // Человек вписал итого: вопрос снят правкой, пояснение остаётся, причины нет; пары пересчитаны из итого.
    const edited = applyEdit(asked('boxes'), 'totalPairs', '120')
    expect(edited.cells.totalPairs).toEqual({ source: '125', value: '120', status: 'fixed', by: 'человек', note: 'итого 125 не делится на 10 коробок' })
    expect(edited.cells.pairsPerBox.value).toBe('12')
    // Человек поправил пары в коробке: итого посчитано заново — без причины (любой).
    for (const reason of ['boxes', 'sizes']) {
      const counted = applyEdit(asked(reason), 'pairsPerBox', '13')
      expect(counted.cells.totalPairs).toEqual({ source: '125', value: '130', status: 'fixed', by: 'расчёт', note: byBoxes })
    }
  })

  it('итого очищено — посчитанные из него пары в коробке очищаются (без «кто решил», пояснения и причины)', () => {
    const before = fromTotal()
    before.cells.pairsPerBox = { ...before.cells.pairsPerBox, options: ['12'], reason: 'sizes' }
    const next = applyEdit(before, 'totalPairs', '')
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '', status: 'ok', options: ['12'] })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '', status: 'fixed', by: 'человек' })
    expect(next.cells.boxes).toBe(before.cells.boxes)
  })

  it('итого не числом — посчитанные пары в коробке тоже очищаются', () => {
    expect(applyEdit(fromTotal(), 'totalPairs', 'много').cells.pairsPerBox).toEqual({ source: '', value: '', status: 'ok' })
  })

  it.each([
    ['вписанные человеком', cell('', '12', 'fixed', { by: BY_HUMAN })],
    ['из файла', cell('12', '12', 'ok')],
  ])('итого очищено — пары в коробке %s не трогаются', (_, pairs) => {
    const before: MarkingRow = { sourceRow: 6, cells: { boxes: cell('10', '10', 'ok'), pairsPerBox: pairs, totalPairs: cell('', '', 'fixed', { by: BY_HUMAN }) } }
    expect(recountRow(before, 'totalPairs')).toBe(before)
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
    expect(next.cells.totalPairs).toEqual({ source: '', value: '120', status: 'ask', reason: 'boxes', note: 'итого 120 не делится на 7 коробок' })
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

describe('clearToAsk', () => {
  it('пустое значение, снова вопрос без «кто решил»; текст из файла, варианты и пояснение остаются, причина и замена ИИ — нет; остальное — те же объекты', () => {
    const before: MarkingRow = { sourceRow: 2, cells: {
      brand: cell('nike', 'Nike', 'fixed', { by: BY_HUMAN, options: ['Nike'], note: 'не узнали', reason: 'sizes', was: 'Adidas' }),
      article: cell('A-1', 'A-1', 'ok'),
    } }
    const copy = structuredClone(before)
    const next = clearToAsk(before, 'brand')
    expect(next.cells.brand).toEqual({ source: 'nike', value: '', status: 'ask', options: ['Nike'], note: 'не узнали' })
    expect('by' in next.cells.brand).toBe(false)
    expect(next.cells.article).toBe(before.cells.article)
    expect(next.sourceRow).toBe(2)
    expect(before).toEqual(copy)
  })

  it('ячейка ИИ (by — модель) тоже становится вопросом без by', () => {
    const before: MarkingRow = { sourceRow: 3, cells: { gender: cell('муж', 'Мужской', 'ai', { by: 'DeepSeek' }) } }
    expect(clearToAsk(before, 'gender').cells.gender).toEqual({ source: 'муж', value: '', status: 'ask' })
  })

  it('очистка коробок — посчитанное из них итого очищается (как при applyEdit с пустыми коробками), пары в коробке не трогаются', () => {
    const before: MarkingRow = { sourceRow: 4, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('12', '12', 'ok'),
      totalPairs: cell('', '120', 'fixed', { by: BY_CALC, note: 'посчитано: коробок × пар в коробке' }),
    } }
    const next = clearToAsk(before, 'boxes')
    expect(next.cells.boxes).toEqual({ source: '10', value: '', status: 'ask' })
    expect(next.cells.totalPairs).toEqual({ source: '', value: '', status: 'ok' })
    expect(next.cells.pairsPerBox).toBe(before.cells.pairsPerBox)
  })

  it('очистка коробок — посчитанные из итого человека пары очищаются, итого человека не трогается', () => {
    const before: MarkingRow = { sourceRow: 5, cells: {
      boxes: cell('10', '10', 'ok'),
      pairsPerBox: cell('', '12', 'fixed', { by: BY_CALC, note: 'посчитано: итого ÷ коробок' }),
      totalPairs: cell('', '120', 'fixed', { by: BY_HUMAN }),
    } }
    const next = clearToAsk(before, 'boxes')
    expect(next.cells.boxes).toEqual({ source: '10', value: '', status: 'ask' })
    expect(next.cells.pairsPerBox).toEqual({ source: '', value: '', status: 'ok' })
    expect(next.cells.totalPairs).toBe(before.cells.totalPairs)
  })

  it('нет такой ячейки — та же строка', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { brand: cell('nike', 'Nike', 'ok') } }
    expect(clearToAsk(before, 'upper')).toBe(before)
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

describe('rememberFits', () => {
  it('подходит, если таких же ячеек (текст и значение) больше одной или текст в поле один раз', () => {
    // «иск. кожа» с пустым значением — две ячейки.
    expect(rememberFits(data(), 'upper', 'ИСК. КОЖА', '')).toBe(true)
    // «иск.кожа» без пробела — единственная ячейка с таким текстом.
    expect(rememberFits(data(), 'upper', 'иск.кожа', '')).toBe(true)
  })

  it('не подходит: ячейка одна, а текст в поле встречается с другими значениями; текста нет', () => {
    expect(rememberFits(data(), 'upper', 'иск. кожа', 'Текстиль')).toBe(false)
    expect(rememberFits(data(), 'upper', 'сетка', '')).toBe(false)
  })
})

describe('askGroups', () => {
  const ruleFields = [...fields, { key: 'document', title: 'Документ соответствия', rule: true }]
  const countFields = [...fields, { key: 'boxes', title: 'Коробок' }, { key: 'totalPairs', title: 'Итого пар' }]

  it('вопросы с тем же текстом (регистр, пробелы) и значением — одна группа; другой текст или поле — свои; не-вопросы не попадают', () => {
    expect(askGroups(data())).toEqual([
      { key: 'upper\u0000иск. кожа\u0000', field: 'upper', text: 'Иск.  Кожа', note: 'не узнали', value: '', indexes: [0, 1] },
      { key: 'upper\u0000иск.кожа\u0000', field: 'upper', text: 'иск.кожа', note: '', value: '', indexes: [2] },
      { key: 'lining\u0000иск. кожа\u0000', field: 'lining', text: 'иск. кожа', note: '', value: '', indexes: [0] },
    ])
  })

  it('одинаковый текст с разными значениями — разные группы', () => {
    const table = result([{ upper: cell('кожа', '', 'ask') }, { upper: cell('Кожа', 'Текстиль', 'ask') }, { upper: cell('кожа', '', 'ask') }])
    expect(askGroups(table).map(({ key, text, value, indexes }) => ({ key, text, value, indexes }))).toEqual([
      { key: 'upper\u0000кожа\u0000', text: 'кожа', value: '', indexes: [0, 2] },
      { key: 'upper\u0000кожа\u0000Текстиль', text: 'Кожа', value: 'Текстиль', indexes: [1] },
    ])
  })

  it('ё и е не различаются', () => {
    const table = result([{ upper: cell('Ёлочка', '', 'ask') }, { upper: cell(' елочка  ', '', 'ask') }])
    expect(askGroups(table).map(({ key, text, indexes }) => ({ key, text, indexes }))).toEqual([{ key: 'upper\u0000елочка\u0000', text: 'Ёлочка', indexes: [0, 1] }])
  })

  it('пустые тексты (и из пробелов) с разными значениями — одна группа на поле', () => {
    const table = result([
      { upper: cell('', '', 'ask') }, { upper: cell(' ', 'Текстиль', 'ask') }, { upper: cell('', 'Натуральная кожа', 'ask') }, { upper: cell('', '', 'ok') },
    ])
    expect(askGroups(table)).toEqual([{ key: 'upper\u0000', field: 'upper', text: '', note: '', value: '', indexes: [0, 1, 2] }])
  })

  it('поле правила — по пояснению (note), а не по тексту из файла', () => {
    const table = { ...result([
      { document: cell('a', '', 'ask', { note: 'нет правила для 40–45' }) },
      { document: cell('b', 'ЕАЭС RU Д-1', 'ask', { note: 'нет правила для 40–45' }) },
      { document: cell('a', '', 'ask', { note: 'другое' }) },
      { document: cell('a', '', 'ask') },
      { document: cell('a', '', 'ok', { note: 'другое' }) },
    ]), fields: ruleFields }
    expect(askGroups(table)).toEqual([
      { key: 'document\u0000note\u0000нет правила для 40–45', field: 'document', text: 'a', note: 'нет правила для 40–45', value: '', indexes: [0, 1] },
      { key: 'document\u0000note\u0000другое', field: 'document', text: 'a', note: 'другое', value: '', indexes: [2] },
      { key: 'document\u0000note\u0000', field: 'document', text: 'a', note: '', value: '', indexes: [3] },
    ])
  })

  it('количества с причиной boxes или sizes — каждая ячейка своя группа; без причины — как обычное поле', () => {
    const table = { ...result([
      { totalPairs: cell('120', '120', 'ask', { reason: 'boxes', note: 'итого 120 не делится на 7 коробок' }) },
      { totalPairs: cell('120', '120', 'ask', { reason: 'boxes', note: 'итого 120 не делится на 7 коробок' }) },
      { totalPairs: cell('120', '120', 'ask') },
      { totalPairs: cell('120', '120', 'ask', { reason: 'sizes' }) },
      { totalPairs: cell('120', '120', 'ask') },
    ]), fields: countFields }
    expect(askGroups(table).map(({ key, note, indexes }) => ({ key, note, indexes }))).toEqual([
      { key: 'totalPairs\u0000120\u0000120', note: '', indexes: [2, 4] },
      { key: 'totalPairs\u0000#0', note: 'итого 120 не делится на 7 коробок', indexes: [0] },
      { key: 'totalPairs\u0000#1', note: 'итого 120 не делится на 7 коробок', indexes: [1] },
      { key: 'totalPairs\u0000#3', note: '', indexes: [3] },
    ])
  })

  it('порядок — по полям, внутри поля по убыванию числа ячеек, при равенстве — по первому появлению', () => {
    const table = result([
      { lining: cell('сетка', '', 'ask'), upper: cell('замша', '', 'ask') },
      { upper: cell('кожа', '', 'ask'), brand: cell('найк', '', 'ask') },
      { upper: cell('кожа', '', 'ask') },
      { upper: cell('текстиль', '', 'ask') },
    ])
    expect(askGroups(table).map(({ field, text, indexes }) => [field, text, indexes])).toEqual([
      ['brand', 'найк', [1]],
      ['upper', 'кожа', [1, 2]],
      ['upper', 'замша', [0]],
      ['upper', 'текстиль', [3]],
      ['lining', 'сетка', [0]],
    ])
  })

  it('вопросов нет — пусто', () => {
    expect(askGroups(result([{ upper: cell('a', 'Текстиль', 'fixed') }]))).toEqual([])
    expect(askGroups(result([]))).toEqual([])
  })
})

describe('matchesColumnFilter', () => {
  const row: MarkingRow = { sourceRow: 2, cells: {
    upper: cell(' Иск.  Кожа ', 'Искусственная Ёлочка', 'ask'),
    lining: cell('текстиль', 'Текстиль', 'ok'),
  } }

  it('нет ячейки поля — не подходит даже без условий', () => {
    expect(matchesColumnFilter(row, { field: 'brand', by: 'source' })).toBe(false)
  })

  it('без условий — подходит любая строка с ячейкой', () => {
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'lining', by: 'value' })).toBe(true)
  })

  it('values — ключ текста (sourceKey) из набора; пустой набор — ничего', () => {
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', values: new Set(['иск. кожа']) })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', values: new Set(['текстиль', 'замша']) })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', values: new Set() })).toBe(false)
    // by value — сравнивается значение, а не текст из файла.
    expect(matchesColumnFilter(row, { field: 'upper', by: 'value', values: new Set(['искусственная елочка']) })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'value', values: new Set(['иск. кожа']) })).toBe(false)
  })

  it('contains — подстрока без учёта регистра, ё и лишних пробелов; пустой contains не мешает', () => {
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', contains: 'КОЖА' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', contains: '  иск.   к' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', contains: 'замша' })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'value', contains: 'ЕЛОЧ' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'value', contains: 'кожа' })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', contains: '' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', contains: '   ' })).toBe(true)
  })

  it('asksOnly — только вопросы', () => {
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', asksOnly: true })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'lining', by: 'source', asksOnly: true })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'lining', by: 'source', asksOnly: false })).toBe(true)
  })

  it('условия складываются через И', () => {
    expect(matchesColumnFilter(row, { field: 'lining', by: 'source', values: new Set(['текстиль']), contains: 'текст' })).toBe(true)
    expect(matchesColumnFilter(row, { field: 'lining', by: 'source', values: new Set(['текстиль']), asksOnly: true })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'lining', by: 'source', values: new Set(['текстиль']), contains: 'кожа' })).toBe(false)
    expect(matchesColumnFilter(row, { field: 'upper', by: 'source', values: new Set(['текстиль']), contains: 'кожа', asksOnly: true })).toBe(false)
  })
})

describe('filterOptions', () => {
  it('по тексту из файла: группы по sourceKey, первое написание, число ячеек и вопросов, по убыванию ячеек', () => {
    expect(filterOptions(data(), 'upper', 'source')).toEqual([
      { key: 'иск. кожа', text: 'Иск.  Кожа', cells: 4, asks: 2 },
      { key: 'иск.кожа', text: 'иск.кожа', cells: 1, asks: 1 },
    ])
  })

  it('по значению; при равенстве — по первому появлению', () => {
    expect(filterOptions(data(), 'upper', 'value')).toEqual([
      { key: '', text: '', cells: 3, asks: 3 },
      { key: 'искусственная кожа', text: 'Искусственная кожа', cells: 1, asks: 0 },
      { key: 'текстиль', text: 'Текстиль', cells: 1, asks: 0 },
    ])
  })

  it('больше ячеек — выше, даже если появился позже', () => {
    const table = result([{ upper: cell('a', '', 'ok') }, { upper: cell('B', '', 'ask') }, { upper: cell('b', '', 'ok') }])
    expect(filterOptions(table, 'upper', 'source')).toEqual([
      { key: 'b', text: 'B', cells: 2, asks: 1 },
      { key: 'a', text: 'a', cells: 1, asks: 0 },
    ])
  })

  it('строки без ячейки поля пропускаются; поля нигде нет — пусто', () => {
    expect(filterOptions(data(), 'lining', 'source')).toEqual([
      { key: 'иск. кожа', text: 'иск. кожа', cells: 1, asks: 1 },
      { key: 'текстиль', text: 'текстиль', cells: 1, asks: 0 },
    ])
    expect(filterOptions(data(), 'brand', 'source')).toEqual([])
  })
})

describe('fillRows', () => {
  it('значение (обрезанное) в выбранные строки как правка человека; остальное — те же объекты', () => {
    const before = data()
    const { result: next, filled, skipped } = fillRows(before, 'upper', [2, 1], '  Текстиль ')
    expect([filled, skipped]).toEqual([2, 0])
    expect(next.rows[1].cells.upper).toEqual({ source: 'иск. кожа', value: 'Текстиль', status: 'fixed', by: 'человек' })
    expect(next.rows[2].cells.upper).toEqual({ source: 'иск.кожа', value: 'Текстиль', status: 'fixed', by: 'человек' })
    expect(next.rows[0]).toBe(before.rows[0])
    expect(next.rows[3]).toBe(before.rows[3])
    expect(next.rows[1].cells.lining).toBe(before.rows[1].cells.lining)
  })

  it('как applyEdit: варианты и пояснение остаются, причина и замена ИИ (was) убираются, количества пересчитываются', () => {
    const table = result([
      { upper: cell('туфли', 'Текстиль', 'ai', { by: 'claude · фото', was: 'Туфли', options: ['Текстиль'], note: 'по фото' }) },
      { boxes: cell('', '', 'ask', { reason: 'boxes' }), pairsPerBox: cell('12', '12', 'ok'), totalPairs: cell('', '', 'ok') },
    ])
    expect(fillRows(table, 'upper', [0], 'Натуральная кожа').result.rows[0].cells.upper)
      .toEqual({ source: 'туфли', value: 'Натуральная кожа', status: 'fixed', by: 'человек', options: ['Текстиль'], note: 'по фото' })
    const counted = fillRows(table, 'boxes', [1], '10').result.rows[1].cells
    expect(counted.boxes).toEqual({ source: '', value: '10', status: 'fixed', by: 'человек' })
    expect(counted.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
  })

  it('строки без ячейки поля пропускаются', () => {
    const before = data()
    const { result: next, filled, skipped } = fillRows(before, 'lining', [0, 1, 2], 'Текстиль')
    expect([filled, skipped]).toEqual([2, 1])
    expect(next.rows[2]).toBe(before.rows[2])
  })

  it('повторы индексов считаются один раз', () => {
    const { result: next, filled, skipped } = fillRows(data(), 'upper', [1, 1, 2, 2], 'Текстиль')
    expect([filled, skipped]).toEqual([2, 0])
    expect(next.rows.map((row) => row.cells.upper.value)).toEqual(['', 'Текстиль', 'Текстиль', 'Искусственная кожа', 'Текстиль'])
  })

  it('пустое значение на несколько строк — ничего не меняется, все пропущены', () => {
    const before = data()
    expect(fillRows(before, 'upper', [0, 1, 1], '   ')).toEqual({ result: before, filled: 0, skipped: 2 })
    expect(fillRows(before, 'upper', [0, 1, 1], '   ').result).toBe(before)
    expect(fillRows(before, 'upper', [3, 4], '').result).toBe(before)
  })

  it('пустое значение в одну строку — очищает её', () => {
    const { result: next, filled, skipped } = fillRows(data(), 'upper', [3], ' ')
    expect([filled, skipped]).toEqual([1, 0])
    expect(next.rows[3].cells.upper).toEqual({ source: 'ИСК. КОЖА', value: '', status: 'fixed', by: 'человек' })
  })

  it('ничего не заполнено — тот же объект', () => {
    const before = data()
    const none = fillRows(before, 'lining', [2], 'Текстиль')
    expect(none.result).toBe(before)
    expect([none.filled, none.skipped]).toEqual([0, 1])
    expect(fillRows(before, 'upper', [], 'Текстиль')).toEqual({ result: before, filled: 0, skipped: 0 })
  })

  it('поле правила — заполняются только вопросы, остальные ячейки не трогаются и идут в пропущенные', () => {
    const before = { ...result([
      { document: cell('', '', 'ask') },
      { document: cell('', 'ЕАЭС RU Д-1', 'ok', { by: 'правило' }) },
      { document: cell('', '36–37: 1; 40–45: ?', 'ask', { note: 'нет правила для 40–45' }) },
      { document: cell('', 'ЕАЭС RU Д-2', 'fixed', { by: BY_HUMAN }) },
      { document: cell('', '', 'ok') },
    ]), fields: [...fields, { key: 'document', title: 'Документ соответствия', rule: true }] }
    const { result: next, filled, skipped } = fillRows(before, 'document', [0, 1, 2, 3, 4], 'ЕАЭС RU Д-3')
    expect([filled, skipped]).toEqual([2, 3])
    expect(next.rows[0].cells.document).toEqual({ source: '', value: 'ЕАЭС RU Д-3', status: 'fixed', by: 'человек' })
    expect(next.rows[2].cells.document).toEqual({ source: '', value: 'ЕАЭС RU Д-3', status: 'fixed', by: 'человек', note: 'нет правила для 40–45' })
    expect(next.rows[1]).toBe(before.rows[1])
    expect(next.rows[3]).toBe(before.rows[3])
    expect(next.rows[4]).toBe(before.rows[4])
  })

  it('поле правила без вопросов среди выбранных — тот же объект', () => {
    const before = { ...result([{ document: cell('', 'ЕАЭС RU Д-1', 'ok', { by: 'правило' }) }]),
      fields: [...fields, { key: 'document', title: 'Документ соответствия', rule: true }] }
    expect(fillRows(before, 'document', [0], 'X')).toEqual({ result: before, filled: 0, skipped: 1 })
    expect(fillRows(before, 'document', [0], 'X').result).toBe(before)
  })

  it('не мутирует исходный объект', () => {
    const before = data()
    const copy = structuredClone(before)
    fillRows(before, 'upper', [0, 1, 2], 'Текстиль')
    expect(before).toEqual(copy)
  })
})

describe('canRemember', () => {
  const no = (reason: string) => ({ ok: false, reason })

  it('вся группа одного текста выбрана — можно', () => {
    expect(canRemember(data(), 'upper', [0, 1])).toEqual({ ok: true })
    expect(canRemember(data(), 'upper', [1, 0])).toEqual({ ok: true })
  })

  it('одиночная ячейка с текстом, который больше нигде в поле не встречается, — можно', () => {
    expect(canRemember(data(), 'upper', [2])).toEqual({ ok: true })
  })

  it('выбраны не все вопросы с этим текстом — нельзя', () => {
    expect(canRemember(data(), 'upper', [0])).toEqual(no('выбраны не все строки с этим текстом'))
    // Выбраны только не-вопросы, а вопросы с тем же текстом остались.
    expect(canRemember(data(), 'upper', [3, 4])).toEqual(no('выбраны не все строки с этим текстом'))
  })

  it('разные тексты среди выбранных — нельзя', () => {
    expect(canRemember(data(), 'upper', [1, 2])).toEqual(no('разные тексты в файле'))
    expect(canRemember(data(), 'upper', [0, 1, 2])).toEqual(no('разные тексты в файле'))
  })

  it('текст в файле с разными значениями, а выбранная ячейка одна такая — нельзя', () => {
    const table = result([{ upper: cell('кожа', '', 'ask') }, { upper: cell('Кожа', 'Текстиль', 'ok') }])
    expect(canRemember(table, 'upper', [0])).toEqual(no('этот текст в файле с разными значениями'))
  })

  it('пусто в файле — нельзя', () => {
    const table = result([{ upper: cell('', '', 'ask') }, { upper: cell('  ', '', 'ask') }])
    expect(canRemember(table, 'upper', [0, 1])).toEqual(no('в файле пусто'))
  })

  it('нет ячеек: пустой выбор или у строки нет ячейки поля', () => {
    expect(canRemember(data(), 'upper', [])).toEqual(no('нет ячеек'))
    expect(canRemember(data(), 'lining', [2])).toEqual(no('нет ячеек'))
    expect(canRemember(data(), 'lining', [0, 2])).toEqual(no('нет ячеек'))
  })

  it('не поле-список или поле правила — нельзя', () => {
    expect(canRemember(data(), 'article', [0])).toEqual(no('не поле-список'))
    expect(canRemember(data(), 'missing', [0])).toEqual(no('не поле-список'))
    const rule = { ...result([{ document: cell('Д-1', '', 'ask') }]),
      fields: [...fields, { key: 'document', title: 'Документ соответствия', options: ['Д-1'], rule: true }] }
    expect(canRemember(rule, 'document', [0])).toEqual(no('поле правила'))
  })
})

describe('humanValues', () => {
  const human = { by: BY_HUMAN }
  // Строки 2–10, верх: «кожа» (0 — вопрос, выделяемый), человек поставил «Текстиль» (1, 8) и «Шёлк» (2, 3 — fixed тоже
  // в счёт); 4 — словарь, 5 — вопрос с правкой человека, 6 — пусто, 7 — другой текст.
  const table = () => result([
    { upper: cell('кожа', '', 'ask') },
    { upper: cell('Кожа', 'Текстиль', 'ok', human) },
    { upper: cell('кожа ', 'Шёлк', 'ok', human) },
    { upper: cell('КОЖА', ' Шёлк ', 'fixed', human) },
    { upper: cell('кожа', 'Натуральная кожа', 'ok', { by: 'словарь' }) },
    { upper: cell('кожа', 'Натуральная кожа', 'ask', human) },
    { upper: cell('кожа', '  ', 'ok', human) },
    { upper: cell('замша', 'Текстиль', 'ok', human) },
    { upper: cell('кожа', 'Текстиль', 'ok', human) },
  ])

  it('значения человека у ячеек с тем же текстом: по убыванию числа; вопросы, не-человек, пустые и другой текст не в счёт', () => {
    expect(humanValues(table(), 'upper', [0], '')).toEqual([{ value: 'Текстиль', count: 2 }, { value: 'Шёлк', count: 2 }])
    expect(humanValues(table(), 'upper', [0], '  ')).toEqual([{ value: 'Текстиль', count: 2 }, { value: 'Шёлк', count: 2 }])
  })

  it('выделенные строки не в счёт; при равном числе — порядок появления', () => {
    expect(humanValues(table(), 'upper', [0, 8], '')).toEqual([{ value: 'Шёлк', count: 2 }, { value: 'Текстиль', count: 1 }])
    expect(humanValues(table(), 'upper', [0, 3], '')).toEqual([{ value: 'Текстиль', count: 2 }, { value: 'Шёлк', count: 1 }])
    expect(humanValues(table(), 'upper', [0, 2, 8], '')).toEqual([{ value: 'Текстиль', count: 1 }, { value: 'Шёлк', count: 1 }])
  })

  it('совпадающее с выбранным значением (с пробелами по краям) не считается', () => {
    expect(humanValues(table(), 'upper', [0], 'Шёлк')).toEqual([{ value: 'Текстиль', count: 2 }])
    expect(humanValues(table(), 'upper', [0], ' Текстиль ')).toEqual([{ value: 'Шёлк', count: 2 }])
  })

  it('у выделенных разные или пустые тексты, нет ячеек — пусто', () => {
    expect(humanValues(table(), 'upper', [0, 7], '')).toEqual([])
    expect(humanValues(result([{ upper: cell('', '', 'ask') }, { upper: cell(' ', 'Текстиль', 'ok', human) }]), 'upper', [0], '')).toEqual([])
    expect(humanValues(table(), 'upper', [], '')).toEqual([])
    expect(humanValues(table(), 'lining', [0], '')).toEqual([])
  })

  it('никто из людей другого не ставил — пусто', () => {
    expect(humanValues(result([{ upper: cell('кожа', '', 'ask') }, { upper: cell('кожа', 'Текстиль', 'ok') }]), 'upper', [0], '')).toEqual([])
  })
})

describe('nextGroup', () => {
  const g = (key: string, field: string): AskGroup => ({ key, field, text: key, note: '', value: '', indexes: [0] })
  const keys = ['brand', 'article', 'upper', 'lining']
  const groups = [g('b1', 'brand'), g('u1', 'upper'), g('u2', 'upper'), g('l1', 'lining')]

  it('без текущей — первая группа', () => {
    expect(nextGroup(groups, null, keys)).toBe(groups[0])
  })

  it('следующая в том же столбце; столбец закончился — первая в следующем', () => {
    expect(nextGroup(groups, { key: 'u1', field: 'upper' }, keys)).toBe(groups[2])
    expect(nextGroup(groups, { key: 'u2', field: 'upper' }, keys)).toBe(groups[3])
  })

  it('после последней — по кругу; единственная — она же', () => {
    expect(nextGroup(groups, { key: 'l1', field: 'lining' }, keys)).toBe(groups[0])
    const one = [g('u1', 'upper')]
    expect(nextGroup(one, { key: 'u1', field: 'upper' }, keys)).toBe(one[0])
  })

  it('текущей нет в списке (решена) — первая в её столбце, иначе первая в следующем столбце, иначе первая', () => {
    expect(nextGroup(groups, { key: 'u0', field: 'upper' }, keys)).toBe(groups[1])
    // В «Артикуле» групп нет — первая в следующем столбце, а не первая вообще.
    expect(nextGroup(groups, { key: 'a1', field: 'article' }, keys)).toBe(groups[1])
    expect(nextGroup(groups, { key: 'l0', field: 'lining' }, keys)).toBe(groups[3])
    // После «Подкладки» столбцов нет — по кругу.
    const early = [g('b1', 'brand'), g('u1', 'upper')]
    expect(nextGroup(early, { key: 'l0', field: 'lining' }, keys)).toBe(early[0])
  })

  it('групп нет — null', () => {
    expect(nextGroup([], null, keys)).toBeNull()
    expect(nextGroup([], { key: 'u1', field: 'upper' }, keys)).toBeNull()
  })
})

describe('initialFields', () => {
  it('артикул и бренд всегда, плюс поля с вопросами — в порядке полей', () => {
    expect(initialFields(data())).toEqual(['brand', 'article', 'upper', 'lining'])
    expect(initialFields(result([{ upper: cell('a', 'Текстиль', 'ok'), lining: cell('', '', 'ask') }]))).toEqual(['brand', 'article', 'lining'])
  })

  it('вопросов нет — только артикул и бренд', () => {
    expect(initialFields(result([{ upper: cell('a', 'Текстиль', 'fixed') }]))).toEqual(['brand', 'article'])
    expect(initialFields(result([]))).toEqual(['brand', 'article'])
  })

  it('порядок — по result.fields; артикула и бренда нет в полях — их нет и в ответе', () => {
    const reordered = { ...result([{ upper: cell('', '', 'ask') }]), fields: [fields[2], fields[1], fields[0], fields[3]] }
    expect(initialFields(reordered)).toEqual(['upper', 'article', 'brand'])
    const plain = { ...result([{ lining: cell('', '', 'ask') }]), fields: [fields[2], fields[3]] }
    expect(initialFields(plain)).toEqual(['lining'])
  })
})
