import { describe, expect, it } from 'vitest'
import { draftPatch, sameErrorPatch, whenText } from './RowPanel'
import type { NctFields, NctRow } from './nctApi'

const fields = (patch: Partial<NctFields> = {}): NctFields => ({
  oktru: 'X', name_ru: 'Молоток ABC', name_kk: 'Молоток ABC', short_name_ru: 'Молоток ABC', country: 'Китай', measure_unit: 'Штука',
  quantity: '796', tnved: '8467', a4282e5d: 'ABC', ...patch,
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
})

describe('whenText', () => {
  const now = new Date(2026, 10, 18, 18, 0)
  it('сегодня — «сегодня в 16:42», иначе дата без года', () => {
    expect(whenText(new Date(2026, 10, 18, 16, 42).toISOString(), now)).toBe('сегодня в 16:42')
    expect(whenText(new Date(2026, 10, 17, 9, 5).toISOString(), now)).toBe('17.11 в 09:05')
    expect(whenText('', now)).toBe('')
  })
})
