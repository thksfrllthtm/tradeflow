import { describe, expect, it } from 'vitest'
import { MarkingFileSummary } from './markingApi'
import { fileAttention, fileMatches, fileProgress, fileState, fileTab } from './markingList'

const item = (extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id: 1, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 10, ready: 10, ask: 0, checked: false, remarks: 0,
  exportedAt: null, hasSource: true, createdByName: 'Alina', createdAt: '2026-11-28T10:00:00Z', ...extra,
})

describe('fileProgress', () => {
  it('заполнено — доля строк без вопросов', () => {
    expect(fileProgress(item({ rows: 443, ready: 410 }))[0]).toEqual({ label: 'Заполнено 410/443', value: 410, max: 443 })
  })

  it('проверка: не проверено / замечаний K / проверено — коротко, без многоточия в узком столбце', () => {
    expect(fileProgress(item({ checked: false }))[1]).toEqual({ label: 'Не проверено', value: 0, max: 1 })
    expect(fileProgress(item({ checked: true, remarks: 2 }))[1]).toEqual({ label: 'Замечаний: 2', value: 1, max: 1, tone: 'warn' })
    expect(fileProgress(item({ checked: true, remarks: 0 }))[1]).toEqual({ label: 'Проверено', value: 1, max: 1 })
  })

  it('выгрузка: не выгружено / выгружено', () => {
    expect(fileProgress(item())[2]).toEqual({ label: 'Не выгружено', value: 0, max: 1 })
    expect(fileProgress(item({ exportedAt: '2026-11-28T12:00:00Z' }))[2]).toEqual({ label: 'Выгружено', value: 1, max: 1 })
  })

  it('файл без строк — 0/0, без деления и NaN', () => {
    const [filled] = fileProgress(item({ rows: 0, ready: 0 }))
    expect(filled).toEqual({ label: 'Заполнено 0/0', value: 0, max: 0 })
  })

  it('ready больше rows (рассинхрон) — полоска не переполняется', () => {
    expect(fileProgress(item({ rows: 5, ready: 7 }))[0]).toMatchObject({ value: 5, max: 5 })
  })
})

describe('fileTab и fileState', () => {
  it('есть вопросы — «Нужно действие»', () => {
    expect(fileTab(item({ ask: 3 }))).toBe('action')
    expect(fileState(item({ ask: 3 }))).toEqual({ tone: 'warn', label: 'Нужно действие' })
  })

  it('вопросов нет, есть замечания — «Нужно действие»', () => {
    expect(fileTab(item({ remarks: 1 }))).toBe('action')
    expect(fileState(item({ remarks: 1 })).label).toBe('Нужно действие')
  })

  it('ни вопросов, ни замечаний, не выгружен — «Готово к вставке»', () => {
    expect(fileTab(item())).toBe('ready')
    expect(fileState(item())).toEqual({ tone: 'info', label: 'Готово к вставке' })
  })

  it('выгружен — «Выгружено»', () => {
    expect(fileTab(item({ exportedAt: '2026-11-28T12:00:00Z' }))).toBe('exported')
    expect(fileState(item({ exportedAt: '2026-11-28T12:00:00Z' }))).toEqual({ tone: 'ok', label: 'Выгружено' })
  })

  it('выгружен, но остались вопросы или замечания — «Нужно действие»', () => {
    expect(fileTab(item({ exportedAt: '2026-11-28T12:00:00Z', ask: 2 }))).toBe('action')
    expect(fileTab(item({ exportedAt: '2026-11-28T12:00:00Z', remarks: 1 }))).toBe('action')
  })
})

describe('fileAttention', () => {
  it('чипы «Ждут ответа» и «Замечаний»', () => {
    expect(fileAttention(item({ ask: 61, remarks: 2 }))).toEqual([
      { tone: 'warn', label: 'Ждут ответа: 61' },
      { tone: 'warn', label: 'Замечаний: 2' },
    ])
    expect(fileAttention(item({ ask: 4 }))).toEqual([{ tone: 'warn', label: 'Ждут ответа: 4' }])
    expect(fileAttention(item({ remarks: 1 }))).toEqual([{ tone: 'warn', label: 'Замечаний: 1' }])
  })

  it('всё в порядке — пустой список', () => {
    expect(fileAttention(item())).toEqual([])
  })
})

describe('fileMatches', () => {
  it('по имени без учёта регистра и ё/е, с пробелами по краям', () => {
    const named = item({ name: 'Заказ Ёлка.XLSX' })
    expect(fileMatches(named, 'ЗАКАЗ')).toBe(true)
    expect(fileMatches(named, 'елка')).toBe(true)
    expect(fileMatches(item({ name: 'елка.xlsx' }), 'Ёлка')).toBe(true)
    expect(fileMatches(named, '  xlsx  ')).toBe(true)
    expect(fileMatches(named, 'сапоги')).toBe(false)
  })

  it('пустой запрос находит всё', () => {
    expect(fileMatches(item(), '')).toBe(true)
    expect(fileMatches(item(), '   ')).toBe(true)
  })
})
