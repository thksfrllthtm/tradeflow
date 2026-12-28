import { describe, expect, it } from 'vitest'
import { draftPatch, historyLine, sameErrorPatch, sameTargets, statusTime, whenText } from './RowPanel'
import type { NctFields, NctHistory, NctRow } from './nctApi'

const fields = (patch: Partial<NctFields> = {}): NctFields => ({
  oktru: 'X', name_ru: 'Молоток ABC', name_kk: 'Молоток ABC', short_name_ru: 'Молоток ABC', country: 'Китай', measure_unit: 'Штука',
  quantity: '796', tnved: '8467', a4282e5d: 'ABC', gtin: '', ...patch,
})
const row = (patch: Partial<NctFields> = {}): NctRow => ({
  id: 2, sourceRow: 35, source: { name: '', hsCode: '', manufacturer: '' }, fields: fields(patch), oktruCandidates: [], oktruState: 'done',
  oktruConfirmed: true, oktruName: '', requestId: 1, status: 'underRevision', ntin: '', productUrl: '', statusDetail: {}, duplicates: [], error: '', updatedAt: '',
})

describe('draftPatch', () => {
  it('берёт только изменённые поля без пробелов по краям, ОКТРУ — всегда (выбор подтверждает)', () => {
    expect(draftPatch(fields(), { country: ' Китай ', tnved: '8467 29 ', oktru: 'X' })).toEqual({ tnved: '8467 29', oktru: 'X' })
  })
})

describe('sameErrorPatch', () => {
  it('переносит только поля замечаний; производитель меняется и в наименованиях', () => {
    const patch = { a4282e5d: 'XYZ', name_ru: 'Молоток XYZ', country: 'Вьетнам', tnved: '8467 29' }
    expect(sameErrorPatch(row(), patch, ['a4282e5d', 'tnved'])).toEqual({
      a4282e5d: 'XYZ', name_ru: 'Молоток XYZ', name_kk: 'Молоток XYZ', short_name_ru: 'Молоток XYZ', tnved: '8467 29',
    })
  })
  it('одинаковые наименования строки меняются вместе, разные — только замеченное', () => {
    expect(sameErrorPatch(row(), { name_ru: 'Дрель' }, ['name_ru'])).toEqual({ name_ru: 'Дрель', name_kk: 'Дрель', short_name_ru: 'Дрель' })
    expect(sameErrorPatch(row({ name_kk: 'Балға' }), { name_ru: 'Дрель' }, ['name_ru'])).toEqual({ name_ru: 'Дрель' })
  })
  it('GTIN в другую строку не переносится, даже если замечание — к нему', () => {
    expect(sameErrorPatch(row(), { gtin: '4607012345678', tnved: '6404' }, ['gtin', 'tnved'])).toEqual({ tnved: '6404' })
  })
})

describe('sameTargets', () => {
  const other = (id: number, patch: Partial<NctFields> = {}) => ({ ...row(patch), id })
  it('правка полей замечаний — только строки, которым она что-то меняет', () => {
    const same = [other(3), other(4)]
    expect(sameTargets(same, { tnved: '8467 29' }, ['tnved']).map((item) => item.id)).toEqual([3, 4])
    expect(sameTargets(same, { country: 'Вьетнам' }, ['tnved'])).toEqual([])
  })
  it('замечание без полей или правки нет — все строки с той же ошибкой', () => {
    const same = [other(3), other(4)]
    expect(sameTargets(same, { country: 'Вьетнам' }, [])).toEqual(same)
    expect(sameTargets(same, {}, ['tnved'])).toEqual(same)
  })
})

describe('statusTime и historyLine', () => {
  const history: NctHistory[] = [
    { rowId: 2, status: 'underRevision', comment: '', createdAt: '2026-11-17T08:00:00Z' },
    { rowId: 2, status: 'onModeration', comment: '', createdAt: '2026-11-17T09:00:00Z' },
    { rowId: 2, status: 'underRevision', comment: 'Нет атрибута', createdAt: '2026-11-17T10:00:00Z' },
  ]
  it('время текущего статуса — последняя такая запись; нет записи — пусто', () => {
    expect(statusTime(history, 'underRevision')).toBe('2026-11-17T10:00:00Z')
    expect(statusTime(history, 'rejected')).toBe('')
    expect(statusTime([], 'underRevision')).toBe('')
  })
  it('запись: дата, время, статус и комментарий', () => {
    const at = new Date(2026, 10, 17, 16, 42).toISOString()
    expect(historyLine({ rowId: 2, status: 'underRevision', comment: 'Нет атрибута', createdAt: at })).toBe('17.11 16:42 — На доработке: Нет атрибута')
    expect(historyLine({ rowId: 2, status: 'onModeration', comment: '', createdAt: at })).toBe('17.11 16:42 — На модерации')
  })
})

describe('whenText', () => {
  const now = new Date(2026, 10, 18, 18, 0)
  it('сегодня — «сегодня в 16:42», иначе дата без года', () => {
    expect(whenText(new Date(2026, 10, 18, 16, 42).toISOString(), now)).toBe('сегодня в 16:42')
    expect(whenText(new Date(2026, 10, 17, 9, 5).toISOString(), now)).toBe('17.11 в 09:05')
    expect(whenText('', now)).toBe('')
  })
})
