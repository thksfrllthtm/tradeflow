import { describe, expect, it } from 'vitest'
import { MarkingCell, MarkingResult, MarkingRow, MarkingRuleValues } from './markingApi'
import { badCode, badSize, ruleEdit, fillRule, lineError, linesText, missingLines, openLines, ruleChoices, sameByRule, textFor } from './ruleFill'

const cell = (value: string, extra: Partial<MarkingCell> = {}): MarkingCell => ({ source: '', value, status: 'ok', ...extra })
const row = (values: Record<string, string | MarkingCell>, sourceRow = 2): MarkingRow => ({
  sourceRow, cells: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'string' ? cell(value) : value])),
})
const rule: MarkingRuleValues = {
  groups: [
    { upper: ['Кожа', 'Замша', 'Нубук'], kinds: ['Ботинки', 'Кеды', 'Угги', 'Лоферы'], kpved: '15.20.13', gpc: '10001076', small: '6403911100', women: '6403911800', men: '6403911600' },
    { upper: ['Кожа', 'Замша', 'Нубук'], kinds: ['Сапоги'], kpved: '15.20.13', gpc: '10001076', small: '6403919100', women: '6403919800', men: '' },
    { upper: ['Текстиль'], kinds: ['Ботинки'], kpved: '15.20.14', gpc: '10001076', small: '6404199000', women: '6404199000', men: '6404199000' },
  ],
  adult: { document: 'Декларация 1', producer: 'Завод' }, child: { document: '', producer: 'Завод для детей' },
}
const table = (rows: MarkingRow[], rulesApplied = false) => ({
  fileName: '', sheets: [], sheet: '', ai: { used: [], error: '' }, rulesApplied, fields: [],
  rows: rows.map((of, i) => ({ ...of, sourceRow: i + 2 })),
}) as MarkingResult & { rulesApplied: boolean }

const A = '1111111111', B = '2222222222'

describe('строки «размер — код»', () => {
  it('открытие: запись по частям, «?» — пустой код; пусто — размеры строки, до 37 и от 38 отдельно; размеров нет — пустая строка', () => {
    const open = (tnved: string, sizes = '36-1, 37-1, 38-1, 39-1') => openLines(row({ sizes, tnved }))
    expect(open(`36–37: ${A}; 38–39: ?`)).toEqual([{ size: '36–37', code: A }, { size: '38–39', code: '' }])
    expect(open(A)).toEqual([{ size: '', code: A }])
    expect(open('')).toEqual([{ size: '36–37', code: '' }, { size: '38–39', code: '' }])
    expect(open('', '40-42')).toEqual([{ size: '', code: '' }])
  })
  it('запись: пробелы и тире — как у сервера, пустые строки пропускаются', () => {
    expect(linesText([{ size: ' 36 - 37 ', code: '1111 1111 11' }, { size: ' ', code: '' }, { size: '40/41', code: B }])).toBe(`36–37: ${A}; 40/41: ${B}`)
  })
  it('размер — число, сдвоенный или диапазон; код — 10 цифр', () => {
    for (const size of ['38', '37.5', '40/41', '36-37', '38–40/41']) expect(badSize({ size, code: '' }), size).toBe(false)
    for (const size of ['', '36, 37', 'все', '36-37-38']) expect(badSize({ size, code: '' }), size).toBe(true)
    expect([badCode({ size: '', code: '6403 911 600' }), badCode({ size: '', code: '640391160' }), badCode({ size: '', code: '?' })]).toEqual([false, true, true])
  })
  it('что исправить — словами: нет размера, нет кода, не цифры, сколько цифр сейчас', () => {
    const errors = [['', A], ['все', A], ['38 - 39', ''], ['38', '6403.91.16'], ['38', '6403 911'], ['38', A]].map(([size, code]) => lineError({ size, code }))
    expect(errors).toEqual(['Впишите размер: 37 или 38–39', 'Размер «все» не понятен. Напишите так: 37 или 38–39', 'Впишите код для размера 38–39', 'В коде могут быть только цифры', 'В коде должно быть 10 цифр, сейчас 7', ''])
  })
  it('другой строке — код диапазона, куда входит каждый её размер; хоть один не входит или размеры не читаются — пусто', () => {
    const lines = [{ size: '36-37', code: A }, { size: '38–42', code: B }]
    expect(textFor(row({ sizes: '37-1, 38-1, 39-1' }), lines)).toBe(`37: ${A}; 38–39: ${B}`)
    expect(textFor(row({ sizes: '40-41-2' }), lines)).toBe(`40/41: ${B}`)
    for (const sizes of ['42-1, 43-1', '37-38-1', '40-42', '']) expect(textFor(row({ sizes }), lines), sizes).toBe('')
  })
  it('не хватает размеров — новые строки по порядку, без повторов', () => {
    const rows = [row({ sizes: '39-1, 38-1' }), row({ sizes: '36-1, 38-1, 40-1' })]
    expect(missingLines(rows, [{ size: '40–42', code: A }])).toEqual([{ size: '36', code: '' }, { size: '38–39', code: '' }])
    expect(missingLines(rows, [{ size: '36–42', code: A }])).toEqual([])
  })
})

describe('ruleChoices', () => {
  const values = (key: string, of = row({})) => ruleChoices(rule, key, of).map(({ value }) => value)
  it('КП ВЭД и GPC — коды правила без повторов; у ТН ВЭД и прочих полей готовых нет; правила нет — пусто', () => {
    expect(values('kpved')).toEqual(['15.20.13', '15.20.14'])
    expect(values('gpc')).toEqual(['10001076'])
    expect([values('tnved'), values('brand'), ruleChoices(undefined, 'gpc', row({}))]).toEqual([[], [], []])
  })
  it('документ и производитель: незаданных нет, у детской строки детский — первым; одинаковые — один', () => {
    expect(values('document')).toEqual(['Декларация 1'])
    expect(ruleChoices(rule, 'producer', row({ child: 'Да' }))).toEqual([{ value: 'Завод для детей', detail: 'Для детской обуви' }, { value: 'Завод', detail: 'Для взрослой обуви' }])
    expect(ruleChoices({ ...rule, child: rule.adult }, 'producer', row({}))).toEqual([{ value: 'Завод' }])
  })
  it('добавленные в правило документы — в выборе после первого, без повторов', () => {
    const more = { ...rule, adultMore: [{ document: 'Декларация 2', producer: 'Завод' }, { document: '', producer: 'Завод 3' }] }
    expect(ruleChoices(more, 'document', row({})).map(({ value }) => value)).toEqual(['Декларация 1', 'Декларация 2'])
    expect(ruleChoices(more, 'producer', row({ child: 'Да' })).map(({ value }) => value)).toEqual(['Завод для детей', 'Завод', 'Завод 3'])
  })
})

describe('ruleEdit', () => {
  const more = { ...rule, adultMore: [{ document: 'Декларация 2', producer: 'Завод 2' }], childMore: [{ document: 'Декларация 2', producer: 'Завод 2 для детей' }] }
  const both = (of: MarkingRow) => [of.cells.document.value, of.cells.producer.value]
  const first = row({ document: 'Декларация 1', producer: 'Завод' })
  it('документ из правила ставит своего производителя; у детской строки — из детских', () => {
    expect(both(ruleEdit(more, first, 'document', 'Декларация 2'))).toEqual(['Декларация 2', 'Завод 2'])
    expect(both(ruleEdit(more, row({ child: 'Да', document: '', producer: '' }), 'document', 'Декларация 2'))).toEqual(['Декларация 2', 'Завод 2 для детей'])
    expect(both(fillRule({ ...table([first, first]), rule: more }, [0, 1], { index: 0, key: 'document' }, () => 'Декларация 2').result.rows[0])).toEqual(['Декларация 2', 'Завод 2'])
  })
  it('документ не из правила и правка производителя второй ячейки не меняют', () => {
    expect(both(ruleEdit(more, first, 'document', 'Свой'))).toEqual(['Свой', 'Завод'])
    expect(both(ruleEdit(more, first, 'producer', 'Завод 2'))).toEqual(['Декларация 1', 'Завод 2'])
    expect(both(ruleEdit(undefined, first, 'document', 'Декларация 2'))).toEqual(['Декларация 2', 'Завод'])
  })
  it('документ стёрли — стёрт и его производитель; вписанный другой остаётся', () => {
    expect(both(ruleEdit(more, row({ document: 'Декларация 2', producer: 'Завод 2' }), 'document', ''))).toEqual(['', ''])
    expect(both(ruleEdit(more, row({ document: 'Декларация 2', producer: 'Свой' }), 'document', ''))).toEqual(['', 'Свой'])
  })
})

describe('sameByRule', () => {
  it('коды — тот же верх и вид, документ — такая же детская или взрослая; своих значений нет — null', () => {
    const result = table([
      row({ upper: 'Кожа', kind: 'Кеды', child: 'Нет', kpved: '', document: '' }), row({ upper: 'Кожа', kind: 'Кеды', child: 'Да', kpved: '', document: '' }),
      row({ upper: 'Кожа', kind: 'Угги', child: 'Нет', kpved: '', document: '' }), row({ upper: '', kind: 'Угги', child: '', kpved: '', document: '' }),
    ])
    expect(sameByRule(result, { index: 0, key: 'kpved' })).toEqual({ label: 'Тот же материал и вид', indexes: [0, 1] })
    expect(sameByRule(result, { index: 0, key: 'document' })).toEqual({ label: 'Взрослая обувь', indexes: [0, 2] })
    // Код ТН ВЭД зависит и от пола: пол не указан — «таких же» нет.
    expect(sameByRule(result, { index: 0, key: 'tnved' })).toBeNull()
    expect(sameByRule(table([row({ upper: 'Кожа', kind: 'Кеды', gender: 'Мужской', tnved: '' }), row({ upper: 'Кожа', kind: 'Кеды', gender: 'Женский', tnved: '' })]), { index: 0, key: 'tnved' }))
      .toEqual({ label: 'Тот же материал, вид и пол', indexes: [0] })
    expect(sameByRule(result, { index: 1, key: 'document' })).toEqual({ label: 'Детская обувь', indexes: [1] })
    expect([sameByRule(result, { index: 3, key: 'kpved' }), sameByRule(result, { index: 3, key: 'document' })]).toEqual([null, null])
  })
})

describe('fillRule', () => {
  const at = { index: 0, key: 'kpved' }
  it('до «Заполнить по правилу»: открытая — всегда, остальные — пустые и вопросы; заполненные и строки вне выбора — те же', () => {
    const before = table([row({ kpved: '15.20.12' }), row({ kpved: '' }), row({ kpved: cell('', { status: 'ask', note: 'нет' }) }), row({ kpved: '15.20.14' }), row({ kpved: '' })])
    const { result, filled } = fillRule(before, [0, 1, 2, 3], at, () => ' 15.20.13 ')
    expect(filled).toBe(3)
    expect(result.rows.map(({ cells }) => cells.kpved.value)).toEqual(['15.20.13', '15.20.13', '15.20.13', '15.20.14', ''])
    expect(result.rows[1].cells.kpved).toMatchObject({ status: 'fixed', by: 'человек' })
    expect(result.rows[3]).toBe(before.rows[3])
  })
  it('после правила пустая ok-ячейка ждёт данных строки — не трогаем; ничего не изменилось — тот же объект', () => {
    const before = table([row({ kpved: '15.20.13' }), row({ kpved: '' })], true)
    const { result, filled } = fillRule(before, [0, 1], at, () => '15.20.13')
    expect(filled).toBe(0)
    expect(result).toBe(before)
  })
  it('пустое значение и ТН ВЭД с «?» не ставятся', () => {
    const before = table([row({ tnved: '' }), row({ tnved: '' })])
    const { result, filled } = fillRule(before, [0, 1], { index: 0, key: 'tnved' }, (of) => of.sourceRow === 2 ? '36: ?' : '')
    expect([filled, result === before]).toEqual([0, true])
  })
})
