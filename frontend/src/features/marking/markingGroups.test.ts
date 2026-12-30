import { describe, expect, it } from 'vitest'
import { MarkingCell, MarkingResult, MarkingRow } from './markingApi'
import { applyEdit, applyToRows, askByField, AskGroup, askGroups, askNote, cellHelp, cellHint, parseCount, fieldTask, rowTodos, BY_CALC, clearToAsk, clientStageNote, clipboardValues, countDecisions, fillRows, filterOptions, optionOf, pasteCells, pasteTargets, initialFields, matchesColumnFilter, nextGroup, nextPanelGroup, PanelCard, PanelItem, panelItems, RowFilter, RowReject, BY_HUMAN, countStatuses, groupRemarks, isGreenFix, lockedChange, mergeStages, recountRow, remarkCells, remarkRowSet, rowMatches, rowStage, sameEdit, selectOptions, stepAsk, toClipboardText, NO_CODES, waybillGroups } from './markingGroups'
import { Shipment, ShipmentItem } from './shipmentsApi'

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

describe('countStatuses', () => {
  it('считает исправления (без автора — auto), ai и ask по всем ячейкам, ok не считает', () => {
    const counts = result([
      { brand: cell('a', 'a', 'ok'), upper: cell('b', 'b', 'fixed'), lining: cell('c', '', 'ask'), article: cell('d', 'd', 'ask') },
      { brand: cell('a', 'a', 'ai'), upper: cell('b', 'b', 'fixed'), lining: cell('c', 'c', 'ok') },
    ])
    expect(countStatuses(counts)).toEqual({ human: 0, auto: 2, ai: 1, ask: 2 })
  })

  it('human — человек и расчёт; auto — пустой by, без by и прочие авторы', () => {
    const counts = result([
      { brand: cell('a', 'b', 'fixed', { by: 'человек' }), upper: cell('b', 'c', 'fixed', { by: 'правило' }), lining: cell('c', 'd', 'fixed', { by: '' }), article: cell('d', '5', 'fixed', { by: 'расчёт' }) },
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

  it('fixed: только словарь (без by) или пустой by — нет; человек или расчёт — да', () => {
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed') }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed', { by: '' }) }), 'fixed')).toBe(false)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed'), lining: cell('c', 'Текстиль', 'fixed', { by: 'человек' }) }), 'fixed')).toBe(true)
    expect(rowMatches(row({ upper: cell('b', 'Текстиль', 'fixed'), article: cell('', '120', 'fixed', { by: 'расчёт' }) }), 'fixed')).toBe(true)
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

  it('rejected — только строки, отклонённые сотрудником; остальные статусы и ячейки не в счёт', () => {
    const asked = row({ brand: cell('a', '', 'ask') })
    expect(rowMatches({ ...asked, stage: 'rejected', stageNote: 'нет документа' }, 'rejected')).toBe(true)
    expect(rowMatches({ ...asked, stage: 'rejected' }, 'rejected')).toBe(true)
    expect(rowMatches({ ...asked, stage: 'received' }, 'rejected')).toBe(false)
    expect(rowMatches({ ...asked, stage: 'processing' }, 'rejected')).toBe(false)
    expect(rowMatches(asked, 'rejected', new Set([2]))).toBe(false)
    // Отклонённая строка остаётся в остальных фильтрах по своим ячейкам.
    expect(rowMatches({ ...asked, stage: 'rejected' }, 'ask')).toBe(true)
  })
})

describe('rowStage', () => {
  const row = (cells: Record<string, MarkingCell>, extra: Partial<MarkingRow> = {}): MarkingRow => ({ sourceRow: 2, cells, ...extra })
  const asked = row({ brand: cell('a', '', 'ask') })
  const filled = row({ brand: cell('a', 'a', 'ok'), upper: cell('b', 'Текстиль', 'fixed', { by: BY_HUMAN }) })

  it('до отправки — по строке: вопрос важнее замечания, без них — «Заполнена»', () => {
    expect(rowStage(asked, false)).toEqual({ label: 'Ждёт ответа', tone: 'warn' })
    expect(rowStage(asked, false, new Set([2]))).toEqual({ label: 'Ждёт ответа', tone: 'warn' })
    expect(rowStage(filled, false, new Set([2]))).toEqual({ label: 'Замечание', tone: 'warn' })
    expect(rowStage(filled, false, new Set([3]))).toEqual({ label: 'Заполнена', tone: '' })
    expect(rowStage(filled, false)).toEqual({ label: 'Заполнена', tone: '' })
  })

  it('отправленный заказ без статуса строки — «На модерации», даже с вопросом и замечанием', () => {
    expect(rowStage(asked, true, new Set([2]))).toEqual({ label: 'На модерации', tone: '' })
    expect(rowStage(filled, true)).toEqual({ label: 'На модерации', tone: '' })
  })

  it('статус сотрудника важнее всего; у отклонённой причина — в подсказке', () => {
    for (const sent of [false, true]) {
      expect(rowStage({ ...asked, stage: 'received', marks: 3 }, sent, new Set([2]))).toEqual({ label: 'Получена', tone: 'ok' })
      expect(rowStage({ ...asked, stage: 'processing' }, sent)).toEqual({ label: 'На обработке', tone: 'info' })
      expect(rowStage({ ...filled, stage: 'rejected', stageNote: 'нет сертификата' }, sent)).toEqual({ label: 'Отклонена', tone: 'error', tip: 'Причина: нет сертификата' })
    }
    // Причины нет — без подсказки.
    expect(rowStage({ ...filled, stage: 'rejected' }, true)).toEqual({ label: 'Отклонена', tone: 'error', tip: undefined })
  })

  it('полученная строка — по самому дальнему шагу кодов: часть — «Шаг N/M» (info), все — «Шаг» (ok); пути нет — «Получена»', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6 }
    const path = (shipped: number, importer = 0, circulated = 0, handed = 0) => ({ shipped, accepted: importer, importer, circulated, handed })
    expect(rowStage(received, true)).toEqual({ label: 'Получена', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(0))).toEqual({ label: 'Получена', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(2))).toEqual({ label: 'Отправлено логистике 2/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(6))).toEqual({ label: 'Отправлено логистике', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(6, 3))).toEqual({ label: 'У импортёра 3/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(6, 6))).toEqual({ label: 'У импортёра', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(6, 6, 1))).toEqual({ label: 'Введено в оборот 1/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(6, 6, 6))).toEqual({ label: 'Введено в оборот', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(6, 6, 6, 4))).toEqual({ label: 'У клиента 4/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(6, 6, 6, 6))).toEqual({ label: 'У клиента', tone: 'ok' })
    // Путь у неполученной строки не важен.
    // Ждут приёмки клиентом — между «Введено в оборот» и «У клиента»; полный текст — в подсказке.
    const tip = 'Передано клиенту, ждёт приёмки'
    expect(rowStage(received, true, undefined, { ...path(6, 6, 6), clientWaiting: 2 })).toEqual({ label: 'Передано клиенту 2/6', tone: 'info', tip })
    expect(rowStage(received, true, undefined, { ...path(6, 6, 6), clientWaiting: 6 })).toEqual({ label: 'Передано клиенту', tone: 'ok', tip })
    expect(rowStage(received, true, undefined, { ...path(6, 6, 6, 4), clientWaiting: 2 })).toEqual({ label: 'У клиента 4/6', tone: 'info' })
    expect(rowStage(received, true, undefined, { ...path(6, 6, 6), clientWaiting: 0 })).toEqual({ label: 'Введено в оборот', tone: 'ok' })
    expect(rowStage({ ...received, stage: 'processing' }, true, undefined, path(6, 6, 6, 6))).toEqual({ label: 'На обработке', tone: 'info' })
  })

  it('коды нанесены (applied), логистике не отправлены — «Коды нанесены»; отправленные — по пути кодов', () => {
    const applied = { ...filled, stage: 'received' as const, marks: 6, applied: true }
    expect(rowStage(applied, true)).toEqual({ label: 'Коды нанесены', tone: 'ok' })
    expect(rowStage(applied, true, undefined, { shipped: 0, accepted: 0, importer: 0, circulated: 0, handed: 0 })).toEqual({ label: 'Коды нанесены', tone: 'ok' })
    expect(rowStage(applied, true, undefined, { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 })).toEqual({ label: 'Отправлено логистике 2/6', tone: 'info' })
  })

  it('логистика приняла коды — «Принято логистикой» (все — ok, часть — N/M); импортёр принял хоть один — «У импортёра»', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6, applied: true }
    const path = (shipped: number, accepted: number, importer = 0) => ({ shipped, accepted, importer, circulated: 0, handed: 0 })
    expect(rowStage(received, true, undefined, path(6, 6))).toEqual({ label: 'Принято логистикой', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(6, 4))).toEqual({ label: 'Принято логистикой 4/6', tone: 'info' })
    // Отправлено больше, чем принято, — статус всё равно по дальнему шагу.
    expect(rowStage(received, true, undefined, path(6, 1))).toEqual({ label: 'Принято логистикой 1/6', tone: 'info' })
    // Логистика ещё не приняла — «Отправлено логистике».
    expect(rowStage(received, true, undefined, path(6, 0))).toEqual({ label: 'Отправлено логистике', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(3, 0))).toEqual({ label: 'Отправлено логистике 3/6', tone: 'info' })
    // Импортёр принял часть — дальний шаг «У импортёра», а не «Принято логистикой», даже если логистика приняла всё.
    expect(rowStage(received, true, undefined, path(6, 6, 1))).toEqual({ label: 'У импортёра 1/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(6, 6, 6))).toEqual({ label: 'У импортёра', tone: 'ok' })
  })

  it('открытый отказ логистики — важнее «Получена», «Коды нанесены» и шагов пути; причина — в подсказке; только у полученной строки', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6 }
    const reject = (note: string, bySystem = false) => ({ shipmentId: 5, note, bySystem })
    const byCargo = { label: 'Отклонено логистикой', tone: 'error', tip: 'Причина: Брак' }
    expect(rowStage(received, true, undefined, undefined, reject('Брак'))).toEqual(byCargo)
    expect(rowStage({ ...received, applied: true }, true, undefined, undefined, reject('Брак'))).toEqual(byCargo)
    expect(rowStage(received, true, undefined, { shipped: 3, accepted: 3, importer: 1, circulated: 0, handed: 0 }, reject('Брак'))).toEqual(byCargo)
    expect(rowStage(received, true, undefined, undefined, reject('Логистика удалена', true))).toEqual({ label: 'Отклонено системой', tone: 'error', tip: 'Логистика удалена' })
    // Причины нет — без подсказки.
    expect(rowStage(received, true, undefined, undefined, reject('')).tip).toBeUndefined()
    expect(rowStage(received, true, undefined, undefined, reject('', true)).tip).toBeUndefined()
    expect(rowStage({ ...received, stage: 'processing' }, true, undefined, undefined, reject('Брак'))).toEqual({ label: 'На обработке', tone: 'info' })
    expect(rowStage(filled, true, undefined, undefined, reject('Брак'))).toEqual({ label: 'На модерации', tone: '' })
  })

  it('приехало не всё — «Приехало не всё N/всего», пока принятые коды у логистики; дальше — обычный шаг; чего нет — в подсказке', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6 }
    const missing = 'Приехало не всё: нет 15271-010.'
    const reject: RowReject = { shipmentId: 5, note: '', bySystem: false, missing }
    const path = (importer: number) => ({ shipped: 4, accepted: 4, importer, circulated: 0, handed: 0 })
    expect(rowStage(received, true, undefined, path(0), reject)).toEqual({ label: 'Приехало не всё 4/6', tone: 'warn', tip: missing })
    expect(rowStage(received, true, undefined, path(3), reject)).toEqual({ label: 'У импортёра 3/6', tone: 'info', tip: missing })
    expect(rowStage(received, true, undefined, { ...path(4), circulated: 4, clientWaiting: 4 }, reject)).toEqual({ label: 'Передано клиенту 4/6', tone: 'info', tip: `Передано клиенту, ждёт приёмки. ${missing}` })
    // Остаток отправили снова (отказа нет) — обычный шаг без подсказки.
    expect(rowStage(received, true, undefined, { ...path(0), shipped: 6 })).toEqual({ label: 'Принято логистикой 4/6', tone: 'info' })
  })

  it('коды переданы не клиенту заказа (recipient) — «Передано: имя» вместо «У клиента» и «Передано клиенту»; ждут приёмки — в подсказке', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6 }
    const path = (handed: number, clientWaiting = 0, recipient: string | undefined = 'Другой Клиент') => ({ shipped: 6, accepted: 6, importer: 6, circulated: 6, handed, clientWaiting, recipient })
    const tip = 'Передано: Другой Клиент, ждёт приёмки'
    expect(rowStage(received, true, undefined, path(6))).toEqual({ label: 'Передано: Другой Клиент', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(4))).toEqual({ label: 'Передано: Другой Клиент 4/6', tone: 'info' })
    expect(rowStage(received, true, undefined, path(0, 6))).toEqual({ label: 'Передано: Другой Клиент', tone: 'ok', tip })
    expect(rowStage(received, true, undefined, path(0, 2))).toEqual({ label: 'Передано: Другой Клиент 2/6', tone: 'info', tip })
    // Имени нет — прежние слова.
    expect(rowStage(received, true, undefined, path(6, 0, ''))).toEqual({ label: 'У клиента', tone: 'ok' })
    expect(rowStage(received, true, undefined, path(0, 6, ''))).toEqual({ label: 'Передано клиенту', tone: 'ok', tip: 'Передано клиенту, ждёт приёмки' })
  })

  it('правка после кодов: просьба и открытая строка важнее кодов, пути и отказа логистики; владельцу (asker) — свои тон и подсказка', () => {
    const received = { ...filled, stage: 'received' as const, marks: 6 }
    const path = { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 }
    const reject: RowReject = { shipmentId: 1, note: 'Брак', bySystem: false }
    expect(rowStage({ ...received, edit: 'asked' }, true, new Set([2]), path, reject)).toEqual({ label: 'Просит правку', tone: 'warn', tip: undefined })
    expect(rowStage({ ...received, edit: 'asked' }, true, undefined, undefined, undefined, true)).toEqual({ label: 'Просит правку', tone: 'warn', tip: 'Ждёт ответа импортёра' })
    expect(rowStage({ ...asked, edit: 'open' }, true)).toEqual({ label: 'На правке', tone: 'info' })
    expect(rowStage({ ...asked, edit: 'open' }, true, new Set([2]), undefined, undefined, true)).toEqual({ label: 'На правке', tone: 'warn' })
    // Отклонённая строка: просьба и правка её отклонения не снимают — причина в подсказке.
    const rejected = { ...filled, stage: 'rejected' as const, stageNote: 'нет фото' }
    expect(rowStage({ ...rejected, edit: 'asked' }, true, undefined, undefined, undefined, true)).toEqual({ label: 'Просит правку', tone: 'warn', tip: 'Ждёт ответа импортёра. Причина отклонения: нет фото' })
    expect(rowStage({ ...rejected, edit: 'asked' }, true)).toEqual({ label: 'Просит правку', tone: 'warn', tip: 'Причина отклонения: нет фото' })
    expect(rowStage({ ...rejected, edit: 'open' }, true, undefined, undefined, undefined, true)).toEqual({ label: 'На правке', tone: 'warn', tip: 'Причина отклонения: нет фото' })
  })

  it('в правке отказано — обычный статус строки, причина — в подсказке после своей', () => {
    const refused = { ...filled, stage: 'received' as const, marks: 6, edit: 'refused' as const, editNote: 'коды уже в печати' }
    const reject: RowReject = { shipmentId: 1, note: 'Брак', bySystem: false }
    for (const asker of [true, false]) {
      expect(rowStage(refused, true, undefined, undefined, undefined, asker)).toEqual({ label: 'Получена', tone: 'ok', tip: 'В правке отказано: коды уже в печати' })
    }
    expect(rowStage({ ...refused, applied: true }, true)).toEqual({ label: 'Коды нанесены', tone: 'ok', tip: 'В правке отказано: коды уже в печати' })
    expect(rowStage({ ...refused, editNote: undefined }, true).tip).toBe('В правке отказано')
    expect(rowStage(refused, true, undefined, undefined, reject)).toEqual({ label: 'Отклонено логистикой', tone: 'error', tip: 'Причина: Брак. В правке отказано: коды уже в печати' })
  })
})

describe('clientStageNote', () => {
  const rows = (...stages: MarkingRow['stage'][]): MarkingRow[] => stages.map((stage, i) => ({ sourceRow: i + 2, cells: {}, stage }))

  it('отметок нет (и строк нет) — «на модерации», info; «На обработке» не в счёт', () => {
    const waiting = { tone: 'info', text: 'Заказ на модерации у импортёра: изменения недоступны' }
    expect(clientStageNote(rows(undefined, undefined))).toEqual(waiting)
    expect(clientStageNote(rows('processing', undefined))).toEqual(waiting)
    expect(clientStageNote([])).toEqual(waiting)
  })

  it('маркировки у всех строк — ok', () => {
    expect(clientStageNote(rows('received', 'received'))).toEqual({ tone: 'ok', text: 'Маркировки получены: коды — в столбце «Коды»' })
  })

  it('получена часть — info с числами', () => {
    expect(clientStageNote(rows('received', 'processing', undefined))).toEqual({ tone: 'info', text: 'Заказ у импортёра: маркировки получены по 1 из 3 строк' })
  })

  it('есть отклонённые — warn, причина в «Статусе»; и без полученных', () => {
    expect(clientStageNote(rows('received', 'rejected', 'rejected', undefined)))
      .toEqual({ tone: 'warn', text: 'Заказ у импортёра: маркировки получены по 1 из 4 строк · отклонено: 2 — причина в столбце «Статус»' })
    expect(clientStageNote(rows('rejected', 'rejected')))
      .toEqual({ tone: 'warn', text: 'Заказ у импортёра: маркировки получены по 0 из 2 строк · отклонено: 2 — причина в столбце «Статус»' })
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

  it('текстовое поле (артикул) — замечания разных строк в группу не складываются: у каждой строки своё значение', () => {
    const groups = groupRemarks(data(), [
      { rows: [2], field: 'article', text: 'Поле не заполнено — впишите значение' },
      { rows: [3], field: 'article', text: 'Поле не заполнено — впишите значение' },
    ])
    expect(groups.map((group) => group.rows)).toEqual([[2], [3]])
    expect(new Set(groups.map((group) => group.key)).size).toBe(2)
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
  const ruled = (rows: Record<string, MarkingCell>[], extra: MarkingResult['fields']) => ({ ...result(rows), fields: [...fields, ...extra] })

  it('заголовки первой строкой в порядке полей (и поля правила), ячейки через табуляцию, строки через \r\n и в конце', () => {
    const table = ruled([
      { lining: cell('', 'Текстиль', 'ok'), brand: cell('Nike', 'Nike', 'ok'), article: cell('A-1', 'A-1', 'ok'), upper: cell('кожа', 'Натуральная кожа', 'fixed'), gpc: cell('', '10001234', 'ok', { by: 'правило' }) },
      // Нет ячейки или пустое значение — пустая ячейка.
      { brand: cell('', '', 'ask'), lining: cell('', '', 'ask') },
    ], [{ key: 'gpc', title: 'GPC', rule: true }])
    expect(toClipboardText(table)).toBe(
      'Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\tGPC\r\n' +
      'Nike\tA-1\tНатуральная кожа\tТекстиль\t10001234\r\n' +
      '\t\t\t\t\r\n')
  })

  it('клиент заказа — первым столбцом в каждой строке; не указан — столбца нет', () => {
    const table = result([{ brand: cell('Nike', 'Nike', 'ok') }, {}])
    expect(toClipboardText({ ...table, clientName: 'L044' })).toBe(
      'Клиент\tТорговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\nL044\tNike\t\t\t\r\nL044\t\t\t\t\r\n')
    expect(toClipboardText({ ...table, clientName: '' })).toBe(toClipboardText(table))
  })

  it('без строк — только заголовки', () => {
    expect(toClipboardText(result([]))).toBe('Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\n')
  })

  it('статус строки, причина отказа и число кодов в буфер не идут — только поля', () => {
    const table = result([{ brand: cell('Nike', 'Nike', 'ok') }, { brand: cell('Nike', 'Nike', 'ok') }])
    table.rows[0] = { ...table.rows[0], stage: 'received', marks: 5 }
    table.rows[1] = { ...table.rows[1], stage: 'rejected', stageNote: 'нет документа' }
    expect(toClipboardText(table)).toBe('Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\nNike\t\t\t\r\nNike\t\t\t\r\n')
  })

  describe('реквизиты производителя', () => {
    const producers = [
      { name: 'Wenzhou Shoes Co., Ltd', taxId: '91330300MA2', address: 'Китай, Вэньчжоу, ул. Обувная, 1' },
      { name: 'Kids Shoes Ltd', taxId: '91330300KID', address: 'Китай, Цюаньчжоу' },
    ]
    const table = (extra: { producers?: typeof producers } = {}) => ({ ...ruled([
      { brand: cell('Nike', 'Nike', 'ok'), producer: cell('', 'Wenzhou Shoes Co., Ltd', 'ok', { by: 'правило' }), gpc: cell('', '1', 'ok') },
      // Название с пробелами по краям — находится.
      { brand: cell('Nike', 'Nike', 'ok'), producer: cell('', '  Kids Shoes Ltd ', 'fixed', { by: BY_HUMAN }), gpc: cell('', '2', 'ok') },
      // Название не из правила и пустое — пустые реквизиты.
      { brand: cell('Nike', 'Nike', 'ok'), producer: cell('', 'Другой завод', 'fixed', { by: BY_HUMAN }), gpc: cell('', '3', 'ok') },
      { brand: cell('Nike', 'Nike', 'ok') },
    ], [{ key: 'producer', title: 'Производитель', rule: true }, { key: 'gpc', title: 'GPC', rule: true }]), ...extra })
    const head = 'Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\tПроизводитель\tНалоговый номер производителя\tЮридический адрес производителя\tGPC\r\n'

    it('сразу после «Производителя» — налоговый номер и адрес по названию', () => {
      expect(toClipboardText(table({ producers }))).toBe(head +
        'Nike\t\t\t\tWenzhou Shoes Co., Ltd\t91330300MA2\tКитай, Вэньчжоу, ул. Обувная, 1\t1\r\n' +
        'Nike\t\t\t\t  Kids Shoes Ltd \t91330300KID\tКитай, Цюаньчжоу\t2\r\n' +
        'Nike\t\t\t\tДругой завод\t\t\t3\r\n' +
        'Nike\t\t\t\t\t\t\t\r\n')
    })

    it('producers нет — столбцы реквизитов есть, ячейки пустые', () => {
      expect(toClipboardText(table())).toBe(head +
        'Nike\t\t\t\tWenzhou Shoes Co., Ltd\t\t\t1\r\n' +
        'Nike\t\t\t\t  Kids Shoes Ltd \t\t\t2\r\n' +
        'Nike\t\t\t\tДругой завод\t\t\t3\r\n' +
        'Nike\t\t\t\t\t\t\t\r\n')
    })

    it('поля «Производитель» нет — нет и столбцов реквизитов', () => {
      const noProducer = { ...result([{ brand: cell('Nike', 'Nike', 'ok'), producer: cell('', 'Wenzhou Shoes Co., Ltd', 'ok') }]), producers }
      expect(toClipboardText(noProducer)).toBe('Торговая марка\tАртикул\tМатериал верха\tМатериал подкладки\r\nNike\t\t\t\r\n')
    })
  })

  // Один столбец key: значения по строкам (без заголовка и \r\n).
  const column = (key: string, values: string[]) => toClipboardText({ fields: [{ key, title: 'X' }], rows: values.map((value, index) => ({ sourceRow: index + 2, cells: { [key]: cell('', value, 'ok') } })) })
    .split('\r\n').slice(1, -1)

  it('документ: вид («Декларация»/«Сертификат») в начале убирается, остальное как есть', () => {
    expect(column('document', [
      'Декларация ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028',
      'Сертификат ЕАЭС RU С-CN.АЯ46.В.00123/24, 01.02.2024 – 31.01.2029',
      'ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028',
      'Декларация',
      'Декларациях ЕАЭС 1',
      'ЕАЭС 1 Декларация',
    ])).toEqual([
      'ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028',
      'ЕАЭС RU С-CN.АЯ46.В.00123/24, 01.02.2024 – 31.01.2029',
      'ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028',
      '',
      'Декларациях ЕАЭС 1',
      'ЕАЭС 1 Декларация',
    ])
    // Вид убирается только у документа.
    expect(column('article', ['Декларация 1'])).toEqual(['Декларация 1'])
  })

  it('документ: вид убирается без учёта регистра, но только отдельным словом', () => {
    expect(column('document', [
      'декларация ЕАЭС N 1',
      'СЕРТИФИКАТ RU С-1',
      'сЕрТиФиКаТ RU С-2',
      'декларациях ЕАЭС 1',
      'СЕРТИФИКАТЫ RU С-1',
    ])).toEqual([
      'ЕАЭС N 1',
      'RU С-1',
      'RU С-2',
      'декларациях ЕАЭС 1',
      'СЕРТИФИКАТЫ RU С-1',
    ])
  })

  it('ТН ВЭД по размерам: «первый-последний: код», сдвоенный размер — диапазон; код без размеров и «?» — как есть', () => {
    expect(column('tnved', [
      '36–37: 6403919100; 38–40/41: 6403999100',
      '40/41: 6403919100',
      '39: 6403919100',
      '6403919100',
      '36–39: 6403919100; 40–45: ?',
      ' 36 – 37 :6403919100 ;; ',
      'все: 6403919100',
    ])).toEqual([
      '36-37: 6403919100; 38-41: 6403999100',
      '40-41: 6403919100',
      '39: 6403919100',
      '6403919100',
      '36-39: 6403919100; 40-45: ?',
      '36-37: 6403919100',
      'все: 6403919100',
    ])
    // Только у tnved: в другом столбце тире остаётся.
    expect(column('article', ['36–37: 1'])).toEqual(['36–37: 1'])
  })

  it('табуляция и переводы строки в значении и заголовке — пробел; значение с кавычки в начале — в кавычках с удвоением', () => {
    const table = { fields: [{ key: 'brand', title: 'Торговая\tмарка\r\nсайта' }, { key: 'article', title: 'Артикул' }], rows: [
      { sourceRow: 2, cells: { brand: cell('', 'A\t2\nB\r\nC\rD', 'ok'), article: cell('', '"Ромашка" ООО', 'ok') } },
      { sourceRow: 3, cells: { brand: cell('', 'ООО "Ромашка"', 'ok'), article: cell('', '"x\ty"', 'ok') } },
    ] }
    expect(toClipboardText(table)).toBe(
      'Торговая марка сайта\tАртикул\r\n' +
      'A 2 B C D\t"""Ромашка"" ООО"\r\n' +
      'ООО "Ромашка"\t"""x y"""\r\n')
  })
})

describe('mergeStages', () => {
  const table = (): MarkingResult => {
    const base = result([{ brand: cell('Nike', 'Nike', 'ok') }, { brand: cell('Nike', 'Nike', 'ok') }, { brand: cell('Adidas', 'Adidas', 'ok') }])
    base.rows[0] = { ...base.rows[0], stage: 'received', marks: 4 }
    base.rows[1] = { ...base.rows[1], stage: 'rejected', stageNote: 'нет документа' }
    return base
  }

  it('статус, причина и число кодов — из ответа по sourceRow; полей в ответе нет — у строки их нет; ячейки свои', () => {
    const before = table()
    const next = mergeStages(before, [
      // Строка 2 возвращена отменой удаления — сервер хранит её без статуса и кодов.
      { sourceRow: 2, cells: { brand: cell('x', 'чужое', 'ok') } },
      { sourceRow: 3, cells: {}, stage: 'processing' },
      { sourceRow: 4, cells: {}, stage: 'received', marks: 2 },
      { sourceRow: 99, cells: {}, stage: 'received', marks: 1 },
    ])

    expect(next).not.toBe(before)
    expect(next.rows).toEqual([
      { sourceRow: 2, cells: before.rows[0].cells },
      { sourceRow: 3, cells: before.rows[1].cells, stage: 'processing' },
      { sourceRow: 4, cells: before.rows[2].cells, stage: 'received', marks: 2 },
    ])
    expect(Object.keys(next.rows[0])).toEqual(['sourceRow', 'cells'])
    expect(next.rows[0].cells).toBe(before.rows[0].cells)
  })

  it('locked — тоже из ответа, даже когда статус и число кодов те же; снят на сервере — уходит', () => {
    const before = table()
    const next = mergeStages(before, [{ ...before.rows[0], locked: true }])
    expect(next.rows[0]).toEqual({ ...before.rows[0], locked: true })
    expect(mergeStages(next, [before.rows[0]]).rows[0]).toEqual(before.rows[0])
  })

  it('правка после кодов (edit, editNote, added) — тоже из ответа; сняли на сервере — уходит', () => {
    const before = table()
    const next = mergeStages(before, [
      { ...before.rows[0], edit: 'refused', editNote: 'нельзя' }, { ...before.rows[1], edit: 'open' }, { ...before.rows[2], added: true },
    ])
    expect(next.rows).toEqual([{ ...before.rows[0], edit: 'refused', editNote: 'нельзя' }, { ...before.rows[1], edit: 'open' }, { ...before.rows[2], added: true }])
    const back = mergeStages(next, before.rows)
    expect(back.rows).toEqual(before.rows)
    expect(Object.keys(back.rows[0])).not.toContain('edit')
  })

  it('sameEdit: различает правку, причину отказа и добавленную строку; пустые значения — как их отсутствие', () => {
    const row: MarkingRow = { sourceRow: 2, cells: {} }
    expect(sameEdit(row, { ...row, edit: undefined, editNote: '', added: false })).toBe(true)
    expect(sameEdit({ ...row, edit: 'asked' }, { ...row, sourceRow: 3, edit: 'asked' })).toBe(true)
    expect(sameEdit(row, { ...row, edit: 'asked' })).toBe(false)
    expect(sameEdit({ ...row, edit: 'asked' }, { ...row, edit: 'open' })).toBe(false)
    expect(sameEdit({ ...row, edit: 'refused', editNote: 'а' }, { ...row, edit: 'refused', editNote: 'б' })).toBe(false)
    expect(sameEdit(row, { ...row, added: true })).toBe(false)
  })

  it('ничего не изменилось (пустые причина и 0 кодов — как их отсутствие) или строки нет в ответе — тот же объект', () => {
    const before = table()
    expect(mergeStages(before, before.rows.map((row) => ({ ...row, cells: {}, stageNote: row.stageNote ?? '', marks: row.marks ?? 0 })))).toBe(before)
    expect(mergeStages(before, [])).toBe(before)
  })
})

describe('lockedChange', () => {
  const row = (sourceRow: number, article: string, total: string, locked?: boolean): MarkingRow =>
    ({ sourceRow, locked, cells: { article: cell('', article, 'ok'), totalPairs: cell('', total, 'ok'), brand: cell('', 'Nike', 'ok') } })
  const rows = [row(2, 'A-1', '10'), row(3, 'A-2', '20', true)]

  it('индекс строки с кодами, у которой сменилось значение любой ячейки или которую удалили; иначе -1', () => {
    expect(lockedChange(rows, [rows[0], row(3, 'A-2', '21', true)])).toBe(1)
    expect(lockedChange(rows, [row(3, 'B', '20')])).toBe(1)
    expect(lockedChange(rows, [row(2, 'B', '11'), rows[1]])).toBe(-1)
    // Любое поле (и то, которого у строки не было) и удаление строки — изменение; статус ячейки без смены значения — нет.
    expect(lockedChange(rows, [rows[0], { ...rows[1], cells: { ...rows[1].cells, brand: cell('', 'Adidas', 'fixed') } }])).toBe(1)
    expect(lockedChange(rows, [rows[0], { ...rows[1], cells: { ...rows[1].cells, color: cell('', 'Белый', 'fixed') } }])).toBe(1)
    expect(lockedChange(rows, [rows[0]])).toBe(1)
    expect(lockedChange(rows, [rows[0], { ...rows[1], cells: { ...rows[1].cells, article: cell('', 'A-2', 'fixed') } }])).toBe(-1)
    expect(lockedChange(rows, [row(3, 'A-2', '20', true)])).toBe(-1)
  })
})

describe('recountRow', () => {
  it('коды строке уже выданы (locked) — количества не пересчитываются', () => {
    const row: MarkingRow = { sourceRow: 2, locked: true, cells: { boxes: cell('', '2', 'ok'), pairsPerBox: cell('', '3', 'ok'), totalPairs: cell('', '7', 'ok') } }
    expect(recountRow(row, 'boxes')).toBe(row)
  })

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

  describe('размерный ряд — на все коробки', () => {
    const sized = (sizes: string, boxes: string, pairs: string, total: string, status: MarkingCell['status'] = 'ok'): MarkingRow => ({ sourceRow: 2, cells: {
      brand: cell('', '', 'ok'), sizes: cell('', sizes, status), boxes: cell('', boxes, 'ok'), pairsPerBox: cell('', pairs, 'ok'), totalPairs: cell('', total, 'ok'),
    } })
    const one = '40-1, 41-2, 42-1', two = '40-2, 41-4, 42-2', three = '40-3, 41-6, 42-3'

    it.each<[string, MarkingRow, string, string, string]>([
      ['вписан на одну коробку — умножен', sized('', '2', '4', '8'), 'sizes', one, two],
      ['вписан на все — как есть', sized('', '2', '4', '8'), 'sizes', two, two],
      ['сдвоенный', sized('', '2', '4', '8'), 'sizes', '40-41-4', '40-41-8'],
      ['не сходится — как есть', sized('', '2', '4', '8'), 'sizes', '40-1, 41-2', '40-1, 41-2'],
      ['больше итого — не уменьшаем', sized('', '2', '4', '8'), 'sizes', '40-4, 41-8, 42-4', '40-4, 41-8, 42-4'],
      ['не читается — как есть', sized('', '2', '4', '8'), 'sizes', '40', '40'],
      ['коробок 1 → 2', sized(one, '1', '4', '4'), 'boxes', '2', two],
      ['коробок 2 → 3', sized(two, '2', '4', '8'), 'boxes', '3', three],
      ['коробок 3 → 1', sized(three, '3', '4', '12'), 'boxes', '1', one],
      ['не делится на прежние коробки — не трогаем', sized('40-1, 41-5, 42-2', '2', '4', '8'), 'boxes', '3', '40-1, 41-5, 42-2'],
      ['правка другого поля ряд не трогает', sized(one, '2', '4', '8'), 'brand', 'Nike', one],
    ])('%s', (_, before, key, value, want) => expect(applyEdit(before, key, value).cells.sizes.value).toBe(want))

    it('пересчитанный ряд — «расчёт»; вопрос остаётся вопросом; у строки с кодами ряд прежний', () => {
      expect(applyEdit(sized(one, '1', '4', '4'), 'boxes', '2').cells.sizes).toEqual({ source: '', value: two, status: 'fixed', by: BY_CALC, note: 'посчитано: ряд одной коробки × 2' })
      expect(applyEdit(sized(one, '1', '4', '4', 'ask'), 'boxes', '2').cells.sizes).toEqual({ source: '', value: two, status: 'ask' })
      expect(applyEdit({ ...sized(one, '2', '4', '8'), locked: true }, 'sizes', one).cells.sizes.value).toBe(one)
    })

    it('«Скопировать для сайта»: ряд старых заказов на одну коробку уходит на все коробки, в том числе у строки с кодами', () => {
      const site = (row: MarkingRow) => toClipboardText({ fields: [{ key: 'sizes', title: 'Размерный ряд' }], rows: [row] })
      for (const row of [sized(one, '2', '4', '8'), { ...sized(one, '2', '4', '8'), locked: true }, sized(two, '2', '4', '8')]) {
        expect(site(row)).toBe('Размерный ряд\r\n' + two + '\r\n')
      }
      expect(site(sized('40-1, 41-2', '2', '4', '8'))).toBe('Размерный ряд\r\n40-1, 41-2\r\n')
    })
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

  it('наименование (name) — просто пустая ok-ячейка без «кто решил», не вопрос; артикул — по-прежнему вопрос', () => {
    const before: MarkingRow = { sourceRow: 2, cells: {
      name: cell('', 'Кроссовки женские', 'fixed', { by: BY_HUMAN }),
      article: cell('A-1', 'A-1', 'fixed', { by: BY_HUMAN }),
    } }
    expect(clearToAsk(before, 'name').cells.name).toEqual({ source: '', value: '', status: 'ok' })
    expect(clearToAsk(before, 'article').cells.article).toEqual({ source: 'A-1', value: '', status: 'ask' })
  })

  it('высота каблука необязательна: очистка — пустая ok-ячейка, не вопрос', () => {
    const before: MarkingRow = { sourceRow: 2, cells: { heel: cell('3', '3 см', 'fixed', { by: BY_HUMAN }) } }
    expect(clearToAsk(before, 'heel').cells.heel).toEqual({ source: '3', value: '', status: 'ok' })
  })
})

describe('пересчёт количеств при ответе', () => {
  const quantities = () => result([
    { boxes: cell('десять', '', 'ask'), pairsPerBox: cell('12', '12', 'ok'), totalPairs: cell('', '', 'ok') },
    { boxes: cell('Десять', '', 'ask'), pairsPerBox: cell('6', '6', 'ok'), totalPairs: cell('', '', 'ok') },
  ])

  it('applyToRows: итого пересчитано только в выбранной строке', () => {
    const before = quantities()
    const next = applyToRows(before, 'boxes', [2], '10')
    expect(next.rows[0].cells.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
    expect(next.rows[1]).toBe(before.rows[1])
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

  it('добавленная вручную строка: каждая её ячейка — своя группа, даже при том же тексте и пустом', () => {
    const table = result([{ upper: cell('', '', 'ask') }, { upper: cell('', '', 'ask') }, { upper: cell('', '', 'ask') }, { upper: cell('', '', 'ask') }])
    table.rows[1].added = true
    table.rows[3].added = true
    expect(askGroups(table).map(({ key, indexes }) => [key, indexes])).toEqual([['upper\u0000', [0, 2]], ['upper\u0000#1', [1]], ['upper\u0000#3', [3]]])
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

  it('не мутирует исходный объект', () => {
    const before = data()
    const copy = structuredClone(before)
    fillRows(before, 'upper', [0, 1, 2], 'Текстиль')
    expect(before).toEqual(copy)
  })
})

describe('копирование и вставка ячеек', () => {
  it('clipboardValues: по строке на ячейку, из Excel — первый столбец; края обрезаны, пустые строки в конце не в счёт', () => {
    expect(clipboardValues('Коричневый')).toEqual(['Коричневый'])
    expect(clipboardValues('  Черный \r\nБелый\r\n')).toEqual(['Черный', 'Белый'])
    expect(clipboardValues('A-1\tЧерный\nA-2\tБелый\n\n')).toEqual(['A-1', 'A-2'])
    expect(clipboardValues('A-1\n\nA-3')).toEqual(['A-1', '', 'A-3'])
    expect(clipboardValues('')).toEqual([])
    expect(clipboardValues(' \n\t\n')).toEqual([])
  })

  it('pasteTargets: одно значение — во все выделенные ячейки', () => {
    expect(pasteTargets(['Текстиль'], [1, 3], [0, 1, 2, 3, 4])).toEqual({ cells: new Map([[1, 'Текстиль'], [3, 'Текстиль']]), extra: 0 })
    expect(pasteTargets(['Текстиль'], [2], [0, 1, 2])).toEqual({ cells: new Map([[2, 'Текстиль']]), extra: 0 })
  })

  it('pasteTargets: несколько значений — вниз от первой выделенной по видимым строкам; пустые пропускаются, лишние — в extra', () => {
    // Видимы строки 0, 2, 3, 4 (строка 1 спрятана фильтром): вставка её перепрыгивает.
    expect(pasteTargets(['а', 'б', 'в'], [0], [0, 2, 3, 4])).toEqual({ cells: new Map([[0, 'а'], [2, 'б'], [3, 'в']]), extra: 0 })
    // Выделение больше или меньше столбика — всё равно от первой выделенной.
    expect(pasteTargets(['а', 'б'], [2, 3, 4], [0, 2, 3, 4])).toEqual({ cells: new Map([[2, 'а'], [3, 'б']]), extra: 0 })
    expect(pasteTargets(['а', '', 'в'], [2], [0, 2, 3, 4])).toEqual({ cells: new Map([[2, 'а'], [4, 'в']]), extra: 0 })
    expect(pasteTargets(['а', 'б', 'в'], [3], [0, 2, 3, 4])).toEqual({ cells: new Map([[3, 'а'], [4, 'б']]), extra: 1 })
  })

  it('pasteTargets: вставлять некуда или нечего — пусто', () => {
    expect(pasteTargets([], [1], [0, 1])).toEqual({ cells: new Map(), extra: 0 })
    expect(pasteTargets(['а'], [], [0, 1])).toEqual({ cells: new Map(), extra: 0 })
    // Первая выделенная спрятана фильтром — от первой видимой выделенной; видимых выделенных нет — некуда.
    expect(pasteTargets(['а', 'б'], [1, 2], [0, 2, 3])).toEqual({ cells: new Map([[2, 'а'], [3, 'б']]), extra: 0 })
    expect(pasteTargets(['а', 'б'], [1], [0, 2, 3])).toEqual({ cells: new Map(), extra: 2 })
  })

  it('optionOf: значение списка — как записано в списке, без учёта регистра, ё и лишних пробелов; нет в списке или поле без списка — undefined', () => {
    const colors = { options: ['Жёлтый', 'Тёмно-синий', 'Черный'] }
    expect(optionOf(colors, ' желтый ')).toBe('Жёлтый')
    expect(optionOf(colors, 'ТЕМНО-СИНИЙ')).toBe('Тёмно-синий')
    expect(optionOf(colors, 'Чёрный')).toBe('Черный')
    expect(optionOf(colors, 'Бордовый')).toBeUndefined()
    expect(optionOf({}, 'Черный')).toBeUndefined()
  })

  it('pasteCells: каждой строке своё значение как правка человека; остальные строки — те же объекты', () => {
    const before = data()
    const { result: next, filled } = pasteCells(before, 'upper', new Map([[1, 'Текстиль'], [2, 'Натуральная кожа']]))
    expect(filled).toBe(2)
    expect(next.rows[1].cells.upper).toEqual({ source: 'иск. кожа', value: 'Текстиль', status: 'fixed', by: 'человек' })
    expect(next.rows[2].cells.upper).toEqual({ source: 'иск.кожа', value: 'Натуральная кожа', status: 'fixed', by: 'человек' })
    expect(next.rows[0]).toBe(before.rows[0])
    expect(next.rows[3]).toBe(before.rows[3])
  })

  it('pasteCells: то же значение не трогает ячейку (она не становится правкой человека), но снимает вопрос; строка без ячейки пропускается', () => {
    const table = result([
      { upper: cell('текстиль', 'Текстиль', 'ai', { by: 'DeepSeek' }) },
      { upper: cell('текстиль', 'Текстиль', 'ask') },
      { lining: cell('текстиль', 'Текстиль', 'ok') },
    ])
    const { result: next, filled } = pasteCells(table, 'upper', new Map([[0, 'Текстиль'], [1, 'Текстиль'], [2, 'Текстиль']]))
    expect(filled).toBe(1)
    expect(next.rows[0]).toBe(table.rows[0])
    expect(next.rows[1].cells.upper).toEqual({ source: 'текстиль', value: 'Текстиль', status: 'fixed', by: 'человек' })
    expect(next.rows[2]).toBe(table.rows[2])
  })

  it('pasteCells: количества пересчитываются, как при правке', () => {
    const table = result([{ boxes: cell('', '', 'ask', { reason: 'boxes' }), pairsPerBox: cell('12', '12', 'ok'), totalPairs: cell('', '', 'ok') }])
    const counted = pasteCells(table, 'boxes', new Map([[0, '10']])).result.rows[0].cells
    expect(counted.boxes).toEqual({ source: '', value: '10', status: 'fixed', by: 'человек' })
    expect(counted.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
  })

  it('pasteCells: ничего не изменилось — тот же объект; исходный не мутируется', () => {
    const before = data()
    const copy = structuredClone(before)
    expect(pasteCells(before, 'upper', new Map())).toEqual({ result: before, filled: 0 })
    expect(pasteCells(before, 'upper', new Map([[3, 'Искусственная кожа']])).result).toBe(before)
    pasteCells(before, 'upper', new Map([[0, 'Текстиль'], [1, 'Текстиль']]))
    expect(before).toEqual(copy)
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

describe('panelItems и countDecisions', () => {
  // Три поля правила после полей сайта. Пояснения без «: » и «; » — подпись пункта правила совпадает с пояснением.
  const ruleFields = [...fields, { key: 'doc', title: 'Документ', rule: true }, { key: 'code', title: 'Код', rule: true }, { key: 'cert', title: 'Сертификат', rule: true }]
  const ask = (note: string, source = '') => cell(source, '', 'ask', { note })
  // Строки 0–4. Сайт: подкладка «сетка» ×3 и пустая (4 строки), верх «кожа» ×2 и пустой (3 строки).
  // Правило: «нет правила» — doc[1], code[0, 4], cert[1] (с пробелами по краям), cert[2]: 4 разные строки; «другое» —
  // doc[0]; «третье» — doc[3]. Всего у правила 5 разных строк — больше, чем у любой карточки поля.
  const table = (): MarkingResult => ({ ...result([
    { upper: cell('кожа', '', 'ask'), lining: cell('сетка', '', 'ask'), doc: ask('другое'), code: ask('нет правила') },
    { upper: cell('кожа', '', 'ask'), lining: cell('сетка', '', 'ask'), doc: ask('нет правила'), cert: ask(' нет правила ') },
    { lining: cell('сетка', '', 'ask'), cert: ask('нет правила') },
    { upper: cell('', '', 'ask'), lining: cell('', '', 'ask'), doc: ask('третье') },
    { code: ask('нет правила') },
  ]), fields: ruleFields })
  const cardsOf = () => { const t = table(); return panelItems(t, askGroups(t)) }

  it('карточки полей — по убыванию строк, «Нет в правиле» — последней, хотя строк у неё больше', () => {
    expect(cardsOf().map((card) => [card.kind, card.title, card.rows])).toEqual([
      ['field', 'Выберите материал подкладки', 4],
      ['field', 'Выберите материал верха', 3],
      ['rule', 'Впишите значения по правилу', 5],
    ])
  })

  it('одно пояснение в трёх полях правила — один пункт: все его группы по порядку полей, count — разных строк; пробелы по краям не различают', () => {
    const rule = cardsOf()[2]
    expect(rule.kind === 'rule' && rule.fields).toEqual(['doc', 'code', 'cert'])
    expect(rule.items.map((item) => [item.label, item.count])).toEqual([['нет правила', 4], ['другое', 1], ['третье', 1]])
    const [item] = rule.items
    expect(item.qty).toBe(false)
    expect(item.groups.map((group) => [group.field, group.indexes])).toEqual([['doc', [1]], ['code', [0, 4]], ['cert', [1]], ['cert', [2]]])
  })

  it('пункты по убыванию count, при равенстве — порядок групп («другое» встретилось раньше «нет правила», но ниже)', () => {
    const [lining, upper, rule] = cardsOf()
    expect(lining.items.map((item) => [item.label, item.count])).toEqual([['В 3 строках в файле «сетка»', 3], ['В 1 строке в файле пусто', 1]])
    expect(upper.items.map((item) => [item.label, item.count])).toEqual([['В 2 строках в файле «кожа»', 2], ['В 1 строке в файле пусто', 1]])
    // «другое» и «третье» — по одной строке: остаются в порядке появления.
    expect(rule.items.map((item) => item.label).slice(1)).toEqual(['другое', 'третье'])
  })

  it('пункт поля — одна группа: «В N строках в файле «текст»» (без пробелов по краям), пустой — «… пусто»; вторая строка — причина и что сделать', () => {
    const t = result([
      { upper: cell('  Иск. кожа ', '', 'ask', { note: ' не узнали материал ' }) },
      { upper: cell('   ', '', 'ask') },
    ])
    const groups = askGroups(t)
    const [card] = panelItems(t, groups)
    expect(card.kind).toBe('field')
    expect(card.items.map(({ label, note, count, qty }) => ({ label, note, count, qty }))).toEqual([
      { label: 'В 1 строке в файле «Иск. кожа»', note: 'Не узнали материал — выберите вариант', count: 1, qty: false },
      { label: 'В 1 строке в файле пусто', note: 'Выберите вариант', count: 1, qty: false },
    ])
    expect(card.items.map((item) => item.groups)).toEqual([[groups[0]], [groups[1]]])
  })

  it('вопрос количеств (boxes, sizes) — «Строка N» (строка таблицы), qty, «исправьте числа»; без пояснения — «Количества не сходятся»; без причины — обычный пункт', () => {
    const t = { ...result([
      { totalPairs: cell('120', '120', 'ok') },
      { totalPairs: cell('125', '125', 'ask', { reason: 'boxes', note: 'итого 125 не делится на 10 коробок' }) },
      { totalPairs: cell('30', '30', 'ask', { reason: 'sizes' }) },
      { totalPairs: cell('40', '40', 'ask') },
    ]), fields: [...fields, { key: 'totalPairs', title: 'Итого пар' }] }
    const [card] = panelItems(t, askGroups(t))
    expect(card.rows).toBe(3)
    expect(card.items.map(({ label, note, count, qty }) => ({ label, note, count, qty }))).toEqual([
      { label: 'Строка 2', note: 'Итого 125 не делится на 10 коробок — исправьте числа', count: 1, qty: true },
      { label: 'Строка 3', note: 'Количества не сходятся — исправьте числа', count: 1, qty: true },
      { label: 'В 1 строке в файле «40»', note: 'Впишите значение', count: 1, qty: false },
    ])
  })

  it('карточка поля — число ячеек всех пунктов; поля без вопросов карточки нет', () => {
    const t = result([{ upper: cell('кожа', '', 'ask'), brand: cell('Nike', 'Nike', 'ok') }, { upper: cell('кожа', '', 'ask') }, { upper: cell('замша', '', 'ask') }])
    expect(panelItems(t, askGroups(t)).map((card) => [card.title, card.rows, card.items.length])).toEqual([['Выберите материал верха', 3, 2]])
  })

  it('вопросов нет — карточек нет; countDecisions — пунктов всех карточек (пункт правила — одно решение)', () => {
    expect(panelItems(data(), [])).toEqual([])
    expect(countDecisions([])).toBe(0)
    // Подкладка 2 + верх 2 + правило 3 (а групп правила — 6).
    expect(countDecisions(cardsOf())).toBe(7)
    expect(askGroups(table()).filter((group) => ['doc', 'code', 'cert'].includes(group.field))).toHaveLength(6)
  })

  it('пункт правила: сочетание верха и вида — «X + Y» без причины, combo; пустое — «нет значения по правилу»; иначе метка до первого «: » или «; », причина после; действия в тексте нет — «впишите вручную»', () => {
    const notes = [
      'В правиле нет сочетания «Натуральная кожа» + «Туфли»: укажите вручную',
      '',
      // rules.go: первый разделитель — «: », «; » дальше остаётся в причине.
      'Размеры «36/37» не разобраны: нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»',
      // Первый — «; »: «: » дальше остаётся в причине.
      'Для размеров 36, 37 кода в правиле нет; впишите вместо «?»: через запятую',
      ' нет кода: впишите вручную ',
      'нет правила',
      // Двоеточие без пробела — не разделитель.
      'ТН ВЭД:6403 не найден',
    ]
    const t = { ...result(notes.map((note) => ({ doc: ask(note) }))), fields: ruleFields }
    const [card] = panelItems(t, askGroups(t))
    expect(card.items.map(({ label, note, combo }) => ({ label, note, combo }))).toEqual([
      { label: 'Натуральная кожа + Туфли', note: '', combo: true },
      { label: 'нет значения по правилу', note: 'впишите вручную', combo: false },
      { label: 'Размеры «36/37» не разобраны', note: 'нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»', combo: false },
      { label: 'Для размеров 36, 37 кода в правиле нет', note: 'впишите вместо «?»: через запятую', combo: false },
      { label: 'нет кода', note: 'впишите вручную', combo: false },
      { label: 'нет правила', note: 'впишите вручную', combo: false },
      { label: 'ТН ВЭД:6403 не найден', note: 'впишите вручную', combo: false },
    ])
    // Похоже на сочетание, но без хвоста «: укажите вручную» — не combo, режется по «: ».
    const almost = { ...result([{ doc: ask('В правиле нет сочетания «A» + «B»: впишите') }]), fields: ruleFields }
    expect(panelItems(almost, askGroups(almost))[0].items.map(({ label, note, combo }) => ({ label, note, combo })))
      .toEqual([{ label: 'В правиле нет сочетания «A» + «B»', note: 'впишите', combo: false }])
    // Пояснение без действия — через тире «впишите вручную».
    const plain = { ...result([{ doc: ask('Код не найден: в правиле только 6402') }]), fields: ruleFields }
    expect(panelItems(plain, askGroups(plain))[0].items.map(({ label, note }) => ({ label, note })))
      .toEqual([{ label: 'Код не найден', note: 'в правиле только 6402 — впишите вручную' }])
  })

  it('добавленные вручную строки — отдельные пункты «Строка N, добавлена вручную»; у правила это в пояснении, поля одной строки — вместе', () => {
    const t = table()
    // Строки 1 и 2: те же «сетка» и «нет правила», что у остальных; у строки 1 — и doc, и cert.
    t.rows[1].added = true
    t.rows[2].added = true
    const cards = panelItems(t, askGroups(t))
    expect(cards.map((card) => [card.title, card.rows])).toEqual([['Выберите материал подкладки', 4], ['Выберите материал верха', 3], ['Впишите значения по правилу', 5]])
    expect(cards[0].items.map((item) => [item.label, item.count])).toEqual([
      ['В 1 строке в файле «сетка»', 1], ['Строка 2, добавлена вручную', 1], ['Строка 3, добавлена вручную', 1], ['В 1 строке в файле пусто', 1],
    ])
    const own = cards[2].items.filter((item) => item.note.includes('добавлена вручную'))
    expect(own.map(({ label, note, count, groups }) => [label, note, count, groups.map((group) => group.field)])).toEqual([
      ['нет правила', 'Строка 2, добавлена вручную — впишите вручную', 1, ['doc', 'cert']],
      ['нет правила', 'Строка 3, добавлена вручную — впишите вручную', 1, ['cert']],
    ])
    expect(countDecisions(cards)).toBe(cards.reduce((sum, card) => sum + card.items.length, 0))
  })

  it('пункты полей сайта — combo false', () => {
    expect(cardsOf().filter((card) => card.kind === 'field').flatMap((card) => card.items.map((item) => item.combo))).toEqual([false, false, false, false])
  })
})

describe('fieldTask', () => {
  it('список — «Выберите / Выбрать», текст — «Укажите / Указать», количества — «Проверьте / Проверить»', () => {
    const tasks = [['upper', 'Материал верха'], ['brand', 'Торговая марка'], ['heel', 'Высота каблука'], ['pairsPerBox', 'Количество пар в одной коробке']]
      .map(([key, title]) => [fieldTask({ key, title }, 'do'), fieldTask({ key, title }, 'todo')])
    expect(tasks).toEqual([
      ['Выберите материал верха', 'Выбрать материал верха'],
      ['Выберите торговую марку', 'Выбрать торговую марку'],
      ['Укажите высоту каблука', 'Указать высоту каблука'],
      ['Проверьте количество пар в коробке', 'Проверить количество пар в коробке'],
    ])
  })

  it('наименование выбирают из списка — «Выберите / Выбрать наименование»', () => {
    expect([fieldTask({ key: 'name', title: 'Наименование' }, 'do'), fieldTask({ key: 'name', title: 'Наименование' }, 'todo')])
      .toEqual(['Выберите наименование', 'Выбрать наименование'])
  })

  it('поля нет в словаре — «Заполните: {название}» / «Заполнить: {название}»', () => {
    expect([fieldTask({ key: 'conformityMark', title: 'Знак соответствия' }, 'do'), fieldTask({ key: 'conformityMark', title: 'Знак соответствия' }, 'todo')])
      .toEqual(['Заполните: Знак соответствия', 'Заполнить: Знак соответствия'])
  })
})

describe('askNote', () => {
  it('причина с заглавной и через тире — что сделать', () => {
    expect(askNote('составной материал', 'выберите вариант')).toBe('Составной материал — выберите вариант')
    expect(askNote('не узнали материал', 'впишите значение')).toBe('Не узнали материал — впишите значение')
    expect(askNote('коробок 10 × пар в коробке 6 = 60, а итого 50', 'исправьте числа')).toBe('Коробок 10 × пар в коробке 6 = 60, а итого 50 — исправьте числа')
  })

  it('начальное «в файле » убирается (оно уже в первой строке пункта)', () => {
    expect(askNote(' в файле не указано, какая кожа ', 'выберите вариант')).toBe('Не указано, какая кожа — выберите вариант')
  })

  it('причина уже кончается на «проверьте» — без действия', () => {
    expect(askNote('размеров меньше трёх: посчитаны как на одну коробку — проверьте', 'исправьте числа')).toBe('Размеров меньше трёх: посчитаны как на одну коробку — проверьте')
  })

  it('в причине уже сказано, что делать, — второе указание не добавляется', () => {
    expect(askNote('в файле заказы нескольких клиентов (L999, LS7721): выберите лист с нужным клиентом', 'впишите значение'))
      .toBe('Заказы нескольких клиентов (L999, LS7721): выберите лист с нужным клиентом')
    expect(askNote('марки нет в списке сайта — сначала заведите её на сайте', 'выберите вариант')).toBe('Марки нет в списке сайта — сначала заведите её на сайте')
  })

  it('в причине уже есть тире (ответы моделей) — действие отдельным предложением', () => {
    expect(askNote('модели ответили по-разному: deepseek — Кожа, gemini — Замша', 'выберите вариант'))
      .toBe('Модели ответили по-разному: deepseek — Кожа, gemini — Замша. Выберите вариант')
  })

  it('причины нет — только действие с заглавной', () => {
    expect(askNote('', 'выберите вариант')).toBe('Выберите вариант')
    expect(askNote('  ', 'впишите значение')).toBe('Впишите значение')
  })
})

describe('rowTodos', () => {
  const todoFields = [...fields, { key: 'heel', title: 'Высота каблука' }, { key: 'document', title: 'Документ соответствия', rule: true }]
  const table = (): MarkingResult => ({ ...result([
    { heel: cell('', '', 'ask'), upper: cell('кожа', '', 'ask'), brand: cell('Nike', 'Nike', 'ok'), document: cell('', '', 'ask') },
    { upper: cell('кожа', 'Натуральная кожа', 'fixed') },
  ]), fields: todoFields })

  it('вопросы — по порядку полей таблицы, поле правила — «Вписать по правилу: {короткое название}»; замечания этой строки — после', () => {
    const remarks = [
      { rows: [3], field: 'upper', text: 'чужая строка' },
      { rows: [2, 3], field: 'brand', text: 'марка не та' },
    ]
    expect(rowTodos(table(), 0, remarks, (field) => field.key === 'document' ? 'Документ' : field.title)).toEqual([
      { field: 'upper', text: 'Выбрать материал верха', kind: 'ask' },
      { field: 'heel', text: 'Указать высоту каблука', kind: 'ask' },
      { field: 'document', text: 'Вписать по правилу: Документ', kind: 'rule' },
      { field: 'brand', text: 'Разобрать замечание: Торговая марка — «марка не та»', kind: 'remark' },
    ])
  })

  it('без вопросов и замечаний — пусто; строки нет — пусто', () => {
    expect(rowTodos(table(), 1, [])).toEqual([])
    expect(rowTodos(table(), 5, [])).toEqual([])
  })
})

describe('nextPanelGroup', () => {
  const g = (key: string, field: string): AskGroup => ({ key, field, text: '', note: '', value: '', indexes: [0] })
  const item = (key: string, ...groups: AskGroup[]): PanelItem => ({ key, label: key, note: '', count: 1, qty: false, combo: false, groups })
  const fieldCard = (key: string, ...items: PanelItem[]): PanelCard => ({ kind: 'field', key, title: key, rows: items.length, items })
  const ruleCard = (...items: PanelItem[]): PanelCard => ({ kind: 'rule', key: 'rule', fields: ['doc', 'kpved'], title: 'Нет в правиле', rows: items.length, items })
  // Группы: верх a1, a2; пол b1; правило: r1 — doc и kpved, r2 — только doc.
  const gA1 = g('a1', 'upper'), gA2 = g('a2', 'upper'), gB1 = g('b1', 'gender')
  const gD1 = g('d1', 'doc'), gK1 = g('k1', 'kpved'), gD2 = g('d2', 'doc')
  // Плоский порядок: a1, a2, b1, r1, r2.
  const before = [fieldCard('upper', item('a1', gA1), item('a2', gA2)), fieldCard('gender', item('b1', gB1)), ruleCard(item('r1', gD1, gK1), item('r2', gD2))]

  it('заполнили не решение (группы нет в before) — null; решений после не осталось — null', () => {
    expect(nextPanelGroup(before, before, g('x', 'upper'))).toBeNull()
    expect(nextPanelGroup(before, [], gA1)).toBeNull()
    expect(nextPanelGroup([], [], gA1)).toBeNull()
  })

  it('пункт правила остался (то же пояснение в других полях) — его первая группа из after', () => {
    const after = [fieldCard('upper', item('a1', gA1), item('a2', gA2)), fieldCard('gender', item('b1', gB1)), ruleCard(item('r1', gK1), item('r2', gD2))]
    expect(nextPanelGroup(before, after, gD1)).toBe(gK1)
  })

  it('пункт правила ушёл — следующий пункт before, который есть в after', () => {
    const after = [fieldCard('upper', item('a1', gA1), item('a2', gA2)), fieldCard('gender', item('b1', gB1)), ruleCard(item('r2', gD2))]
    expect(nextPanelGroup(before, after, gK1)).toBe(gD2)
  })

  it('обычное поле заново не открывается, даже если пункт остался, — следующий по порядку', () => {
    expect(nextPanelGroup(before, before, gA1)).toBe(gA2)
  })

  it('следующие пункты, которых нет в after, пропускаются; берётся группа из after', () => {
    const gD1left = g('d1', 'doc')
    const after = [fieldCard('upper', item('a1', gA1)), ruleCard(item('r1', gD1left), item('r2', gD2))]
    expect(nextPanelGroup(before, after, gA1)).toBe(gD1left)
  })

  it('после найденного в after ничего нет — по кругу первый пункт after (порядок after, не before)', () => {
    // r2 — последний; в after первым стоит пол (после заполнения карточки пересортировались).
    const after = [fieldCard('gender', item('b1', gB1)), fieldCard('upper', item('a2', gA2))]
    expect(nextPanelGroup(before, after, gD2)).toBe(gB1)
    // Следующих нет в after, есть только новый пункт (пересчёт количеств добавил вопрос).
    const gN = g('n1', 'totalPairs')
    expect(nextPanelGroup(before, [fieldCard('totalPairs', item('n1', gN))], gB1)).toBe(gN)
  })
})

describe('waybillGroups', () => {
  // Строки 2, 3, … с кодами по порядку marks; shipped — сколько кодов строки уже отправлено.
  const order = (marks: number[], shipped: Record<number, number> = {}) => ({
    rows: marks.map((n, index): MarkingRow => ({ sourceRow: index + 2, cells: {}, stage: 'received', marks: n })),
    codePath: Object.fromEntries(Object.entries(shipped).map(([row, n]) => [row, { shipped: n, accepted: 0, importer: 0, circulated: 0, handed: 0 }])),
  })
  const item = (sourceRow: number, count: number, status?: ShipmentItem['status']): ShipmentItem =>
    ({ fileId: 1, fileName: 'заказ.xls', sourceRow, name: 'Кеды', article: 'A-1', sizes: '36-40', count, status })
  const shipment = (id: number, day: number, items: ShipmentItem[], status: Shipment['status'] = 'sent'): Shipment => ({
    id, status, note: '', clientId: 9, clientName: 'Клиент', cargoId: 4, cargoName: 'Карго', codeCount: 0, createdAt: `2026-12-${day}T10:00:00Z`,
    decidedAt: null, items, rejectedBySystem: false, cargoDeleted: false,
  })
  const reject = (shipmentId: number, bySystem = false): RowReject => ({ shipmentId, note: '', bySystem })
  const brief = (groups: ReturnType<typeof waybillGroups>) => groups.map(({ id, indexes }) => [id, indexes])

  it('накладные — по возрастанию номера, «Не отправлено» — последней; внутри — порядок файла, в «Не отправлено» сначала строки с отказом', () => {
    // Строки 2, 5, 6 не отправлены, у 5 и 6 — открытые отказы.
    const groups = waybillGroups(order([1, 1, 1, 1, 1, 1]), [
      shipment(9, 17, [item(3, 1)]), shipment(4, 13, [item(7, 1), item(4, 1)]),
    ], new Map([[6, reject(2)], [5, reject(3)]]))
    expect(brief(groups)).toEqual([[4, [2, 5]], [9, [1]], [0, [3, 4, 0]]])
    expect(groups.map((group) => group.shipment?.id ?? null)).toEqual([4, 9, null])
  })

  it('строки без кодов — отдельной группой в самом конце, а не в «Не отправлено»; отправлено всё, кроме них, — «Не отправлено» нет', () => {
    const groups = waybillGroups(order([0, 2, 0, 3]), [shipment(4, 13, [item(3, 2)])], null)
    expect(brief(groups)).toEqual([[4, [1]], [0, [3]], [NO_CODES, [0, 2]]])
    expect(groups.map((group) => group.codes)).toEqual([2, 3, 0])
    expect(brief(waybillGroups(order([0, 2]), [shipment(4, 13, [item(3, 2)])], null))).toEqual([[4, [1]], [NO_CODES, [0]]])
  })

  it('передач нет — одна группа «Не отправлено»; все строки отправлены — её нет', () => {
    expect(brief(waybillGroups(order([1, 1]), [], null))).toEqual([[0, [0, 1]]])
    expect(brief(waybillGroups(order([1, 1]), [shipment(4, 13, [item(2, 1), item(3, 1)])], null))).toEqual([[4, [0, 1]]])
  })

  it('строка в нескольких передачах — в самой новой неотклонённой, в каком бы порядке они ни пришли', () => {
    const file = order([4, 4, 4])
    // Строка 2: обе приняты к отправке — новая (5). Строка 3: в 4 отклонена, в 5 отправлена снова. Строка 4: новая отклонена — остаётся в 4.
    const older = shipment(4, 13, [item(2, 1), item(3, 4, 'rejected'), item(4, 1)])
    const newer = shipment(5, 14, [item(2, 3), item(3, 4), item(4, 3, 'rejected')])
    for (const list of [[older, newer], [newer, older]]) expect(brief(waybillGroups(file, list, null))).toEqual([[4, [2]], [5, [0, 1]]])
    // Новее — по времени создания, а не по номеру.
    expect(brief(waybillGroups(order([2]), [shipment(8, 12, [item(2, 1)]), shipment(3, 15, [item(2, 1)])], null))).toEqual([[3, [0]]])
  })

  it('строку отклонили и снова не отправили — «Не отправлено»', () => {
    expect(brief(waybillGroups(order([2, 2]), [shipment(4, 13, [item(2, 2, 'rejected'), item(3, 2, 'accepted')], 'accepted')], new Map([[2, reject(4)]]))))
      .toEqual([[4, [1]], [0, [0]]])
  })

  it('открытый отказ важнее другой накладной: часть кодов принята, остальное отклонено — строка в «Не отправлено», коды — остаток', () => {
    // Строка 2 — 10 кодов: 6 принято по накладной 4, 4 отклонены в передаче 5; строка 3 — в накладной 4.
    const list = [shipment(4, 13, [item(2, 6, 'accepted'), item(3, 3, 'accepted')], 'accepted'), shipment(5, 14, [item(2, 4, 'rejected')], 'rejected')]
    const numbers = (rejects: ReadonlyMap<number, RowReject> | null) => waybillGroups(order([10, 3], { 2: 6, 3: 3 }), list, rejects)
      .map(({ id, indexes, codes, accepted, rejected }) => ({ id, indexes, codes, accepted, rejected }))
    expect(numbers(new Map([[2, reject(5)]]))).toEqual([
      { id: 4, indexes: [1], codes: 3, accepted: 1, rejected: 0 }, { id: 0, indexes: [0], codes: 4, accepted: 0, rejected: 1 },
    ])
    // Отказ закрыт (в rejects его нет) — строка в своей накладной.
    expect(numbers(null)).toEqual([{ id: 4, indexes: [0, 1], codes: 9, accepted: 2, rejected: 0 }])
  })

  it('приехало не всё — строка остаётся в своей накладной принятой, а не в «Не отправлено»; коды — без неприехавших', () => {
    const short: ShipmentItem = { ...item(2, 10, 'accepted'), missing: 4 }
    const groups = waybillGroups(order([10, 3], { 2: 6, 3: 3 }), [shipment(4, 13, [short, item(3, 3, 'accepted')], 'accepted')], new Map([[2, { ...reject(4), missing: 'Приехало не всё: нет 4 кодов.' }]]))
    expect(groups.map(({ id, indexes, codes, accepted, rejected }) => ({ id, indexes, codes, accepted, rejected }))).toEqual([{ id: 4, indexes: [0, 1], codes: 9, accepted: 2, rejected: 0 }])
  })

  it('числа: коды накладной — из её состава, неотправленных — остаток; принятые строки; отказ системы не считается', () => {
    // Строка 2 — 10 кодов, в накладной 6; строка 3 — принята; строки 4–6 не отправлены: 5 кодов (2 ушли раньше), 7 и строка без кодов.
    const groups = waybillGroups(order([10, 3, 5, 7, 0], { 2: 6, 3: 3, 4: 2 }), [shipment(4, 13, [item(2, 6, 'sent'), item(3, 3, 'accepted')])],
      new Map([[4, reject(2)], [5, reject(3, true)]]))
    expect(groups.map(({ id, codes, accepted, rejected }) => ({ id, codes, accepted, rejected }))).toEqual([
      { id: 4, codes: 9, accepted: 1, rejected: 0 }, { id: 0, codes: 10, accepted: 0, rejected: 1 }, { id: NO_CODES, codes: 0, accepted: 0, rejected: 0 },
    ])
  })

  it('решение — по строке, а не по передаче: передача принята, строка отклонена — не в накладной; у строки нет статуса — статус передачи', () => {
    const file = order([1, 1])
    expect(waybillGroups(file, [shipment(4, 13, [item(2, 1, 'rejected'), item(3, 1, 'accepted')], 'accepted')], null).map(({ id, indexes, accepted }) => [id, indexes, accepted]))
      .toEqual([[4, [1], 1], [0, [0], 0]])
    // Старые передачи без статуса строк.
    expect(waybillGroups(file, [shipment(4, 13, [item(2, 1)], 'accepted'), shipment(5, 14, [item(3, 1)], 'rejected')], null).map(({ id, indexes, accepted }) => [id, indexes, accepted]))
      .toEqual([[4, [0], 1], [0, [1], 0]])
  })
})

describe('parseCount', () => {
  it.each<[string, number | null]>([
    ['4', 4], [' 1 200 ', 1200], ['0', 0], ['8.0', 8], ['16,00', 16], ['1000000', 1_000_000],
    ['', null], ['4 шт', null], ['-4', null], ['1,5', null], ['1,000', null], ['1000001', null],
  ])('«%s» → %s — как на сервере', (text, n) => expect(parseCount(text)).toBe(n))
})

describe('cellHint', () => {
  const row = (boxes: string, pairsPerBox: string, totalPairs: string) => result([{
    boxes: cell('', boxes, 'ok'), pairsPerBox: cell('', pairsPerBox, 'ok'), totalPairs: cell('', totalPairs, 'ok'),
  }]).rows[0]
  // Строки под полем; ✓ и ! — тон.
  const sizes = (text: string, of?: MarkingRow, many?: boolean) => {
    return cellHint('sizes', text, of, many).map((line) => `${line.tone === 'ok' ? '✓ ' : line.tone === 'warn' ? '! ' : ''}${line.text}`)
  }
  const unread = ['! Не понятно, сколько пар. Напишите так: 40-1, 41-2, 42-1']
  const three = '40 — 1 пара · 41 — 2 пары · 42 — 1 пара'

  it.each<[string, string, MarkingRow | undefined, string[]]>([
    ['пусто', ' ', undefined, []],
    ['сумма — итого', '40-1, 41-2, 42-1', row('1', '4', '4'), [three, '✓ Всего 4, как в «Итого пар»']],
    ['ряд одной коробки — показан на все коробки', '40-1, 41-2, 42-1', row('2', '4', '8'), ['40 — 2 пары · 41 — 4 пары · 42 — 2 пары', '✓ Всего 8, как в «Итого пар»']],
    ['не сходится', '40-1, 41-4', row('1', '4', '4'), ['40 — 1 пара · 41 — 4 пары', '! По размерам 5 пар, а итого 4']],
    ['итого пусто', '40-1, 41-2, 42-1', row('2', '4', ''), [three, 'Всего 4 пары']],
    ['итого не число', '40-5', row('', '', '4 шт'), ['40 — 5 пар', 'Всего 5 пар']],
    ['сдвоенный', '40-41-4', undefined, ['40-41 — 4 пары', 'Всего 4 пары']],
    ['длинное тире, пробелы, дробный, лишняя запятая', '36 – 2,37.5—1,', undefined, ['36 — 2 пары · 37.5 — 1 пара', 'Всего 3 пары']],
    ['похоже на диапазон', '36–41', row('1', '6', '6'), unread],
    ['похоже на диапазон, но сошлось с итого', '36–41', row('', '', '41'), ['36 — 41 пара', '✓ Всего 41, как в «Итого пар»']],
    ['похоже на диапазон, но сошлось с парами в коробке', '36-41', row('2', '41', '82'), ['36 — 82 пары', '✓ Всего 82, как в «Итого пар»']],
    ['количество больше 50 — не диапазон', '36-60', undefined, ['36 — 60 пар', 'Всего 60 пар']],
    ['диапазон', '40-42', undefined, unread],
    ['без количества', '40', undefined, unread],
    ['другой знак', '40=1', undefined, unread],
    ['количество 0', '40-0', undefined, unread],
    ['размер вне 10–50', '51-1', undefined, unread],
    ['не читается одна часть', '40-1, 41', undefined, unread],
  ])('размерный ряд: %s', (_name, text, of, lines) => expect(sizes(text, of)).toEqual(lines))

  it('ответ в несколько строк — без сверки с итого и коробками; «36-41» — по открытой строке', () => {
    expect(sizes('40-1, 41-4', row('1', '4', '4'), true)).toEqual(['40 — 1 пара · 41 — 4 пары', 'Всего 5 пар'])
    expect(sizes('36-41', row('1', '41', '41'), true)).toEqual(['36 — 41 пара', 'Всего 41 пара'])
    expect(cellHint('totalPairs', '', row('1', '4', ''), true)).toEqual([])
  })

  it('количества: у итого — сколько выходит, пока набрано не столько; не число — предупреждение; у прочих полей — пусто', () => {
    expect(cellHint('totalPairs', '4', row('1', '4', '4'))).toEqual([])
    for (const total of ['', '5']) expect(cellHint('totalPairs', total, row('1', '4', '4'))).toEqual([{ text: 'В этой строке: 1 × 4 = 4' }])
    expect(cellHint('totalPairs', '', row('1', '', ''))).toEqual([])
    for (const key of ['boxes', 'pairsPerBox', 'totalPairs']) expect(cellHint(key, '4 шт')).toEqual([{ text: 'Нужно только число, например 4', tone: 'warn' }])
    expect(cellHint('boxes', '8.0')).toEqual([])
    expect(cellHint('brand', '')).toEqual([])
  })

  it('коды правила: не того вида — предупреждение с тем, что исправить', () => {
    const said = (key: string, text: string) => cellHint(key, text).map((line) => `${line.tone} ${line.text}`)
    for (const [key, text] of [['kpved', ''], ['kpved', ' 15.20.13 '], ['gpc', ''], ['gpc', '10001076'], ['document', 'x'], ['tnved', '']]) expect(said(key, text), key).toEqual([])
    for (const bad of ['152013', '15.20.1']) expect(said('kpved', bad)).toEqual(['warn Нужен код вида 15.20.13'])
    expect(said('gpc', '1000107')).toEqual(['warn В коде должно быть 8 цифр, сейчас 7'])
    expect(said('gpc', '1000.107')).toEqual(['warn В коде могут быть только цифры'])
  })
  it('что писать — у каждого поля без списка; пример сам проходит проверку', () => {
    for (const key of ['article', 'heel', 'sizes', 'boxes', 'pairsPerBox', 'totalPairs', 'conformityMark', 'document', 'producer', 'kpved', 'gpc']) {
      const help = cellHelp(key)
      expect(help?.text, key).toMatch(/^Впишите/)
      expect(cellHint(key, (help?.example ?? '').replace('Например, ', '')).some(({ tone }) => tone === 'warn'), key).toBe(false)
    }
    expect(cellHelp('brand')).toBeNull()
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
