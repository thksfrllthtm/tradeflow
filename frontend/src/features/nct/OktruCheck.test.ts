import { describe, expect, it } from 'vitest'
import { oktruOptions } from './OktruCheck'
import type { NctRow, OktruCandidate } from './nctApi'

const candidate = (code: string, source: OktruCandidate['source'] = 'ai'): OktruCandidate => ({ code, name: `Категория ${code}`, confidence: 50, reason: '', source })
const row = (oktru: string, candidates: OktruCandidate[]): NctRow => ({
  id: 1, sourceRow: 1, source: { name: 'Болгарка', hsCode: '', manufacturer: '' },
  fields: { oktru, name_ru: '', name_kk: '', short_name_ru: '', country: '', measure_unit: '', quantity: '', tnved: '', a4282e5d: '' },
  oktruCandidates: candidates, oktruState: 'done', oktruConfirmed: false, oktruName: 'Из справочника', requestId: null, status: 'draft', ntin: '', productUrl: '',
  statusDetail: {}, duplicates: [], error: '', updatedAt: '',
})

describe('oktruOptions', () => {
  it('первые три кандидата, если предложенный среди них', () => {
    expect(oktruOptions(row('B', [candidate('A'), candidate('B'), candidate('C'), candidate('D')])).map((item) => item.code)).toEqual(['A', 'B', 'C'])
  })

  it('предложенный не из первых трёх — первым, с данными кандидата; не кандидат — с названием строки и без процента', () => {
    expect(oktruOptions(row('D', [candidate('A'), candidate('B'), candidate('C'), candidate('D', 'memory')])).map((item) => [item.code, item.source]))
      .toEqual([['D', 'memory'], ['A', 'ai'], ['B', 'ai']])
    const [own] = oktruOptions(row('X', [candidate('A')]))
    expect(own).toMatchObject({ code: 'X', name: 'Из справочника', source: 'search' })
  })

  it('без кандидатов и предложения — пусто (только поиск по справочнику)', () => {
    expect(oktruOptions(row('', []))).toEqual([])
  })
})
