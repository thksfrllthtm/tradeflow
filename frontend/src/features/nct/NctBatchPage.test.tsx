// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { NctBatchPage } from './NctBatchPage'
import { NctBatch, NctRow, nctApi } from './nctApi'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./nctApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./nctApi')>()
  return { nctApi: { ...actual.nctApi, batch: vi.fn(), refresh: vi.fn(), status: vi.fn(), settings: vi.fn(), units: vi.fn(), countries: vi.fn(), setRows: vi.fn(), updateRow: vi.fn() } }
})
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 1, name: 'Администратор', email: 'admin@example.com', role: 'admin' }

const row = (id: number, country: string): NctRow => ({
  id, sourceRow: id + 1, source: { name: 'Сверло', hsCode: '', manufacturer: '' },
  fields: { oktru: 'X', name_ru: 'Сверло', name_kk: 'Сверло', short_name_ru: 'Сверло', country, measure_unit: 'Штука', quantity: '796', tnved: '', a4282e5d: '', gtin: '' },
  oktruCandidates: [], oktruState: 'done', oktruConfirmed: true, oktruName: '', requestId: null, status: 'draft', ntin: '', productUrl: '',
  statusDetail: {}, duplicates: [], error: '', updatedAt: '',
})
const batch: NctBatch = { id: 5, name: 'Инвойс', company: '357', invoiceNumber: '357-72', createdAt: '2026-12-17T10:00:00Z', rows: [row(1, 'Вьетнам'), row(2, ''), row(3, 'КИТАЙ')], history: [] }

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(nctApi.batch).mockResolvedValue(batch)
  vi.mocked(nctApi.refresh).mockResolvedValue()
  vi.mocked(nctApi.status).mockResolvedValue({ configured: true, companies: ['357'], baseUrl: '', aiConfigured: true, dictionaries: { oktru: 1, country: 1, measure_unit: 1 } })
  vi.mocked(nctApi.settings).mockResolvedValue({ measureUnit: 'Штука', units: ['Штука'], autoDuplicateThreshold: 0 })
  vi.mocked(nctApi.units).mockResolvedValue([{ code: '796', name: 'Штука' }])
  vi.mocked(nctApi.countries).mockResolvedValue([{ code: 'VN', name: 'ВЬЕТНАМ' }, { code: 'CN', name: 'КИТАЙ' }])
  vi.mocked(nctApi.setRows).mockResolvedValue(2)
  vi.stubGlobal('confirm', vi.fn(() => true))
  // jsdom не умеет scrollIntoView (список стран прокручивается к выбранной).
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (Element.prototype as Partial<Element>).scrollIntoView })

describe('NctBatchPage, «Изменить для всех»', () => {
  it('страна во все строки партии — один запрос на сервер, число строк в итоге — из ответа', async () => {
    const actor = userEvent.setup()
    render(<NctBatchPage user={admin} batchId={5} onLogout={() => undefined} />)
    await actor.click(await screen.findByRole('button', { name: 'Изменить для всех' }))
    await actor.click(await screen.findByRole('option', { name: /Китай/ }))

    expect(window.confirm).toHaveBeenCalledWith('Поставить страну «КИТАЙ» в 2 строках?')
    expect(await screen.findByText('Страна «КИТАЙ» — в 2 строках')).toBeTruthy()
    expect(nctApi.setRows).toHaveBeenCalledTimes(1)
    expect(nctApi.setRows).toHaveBeenCalledWith(5, [], 'country', 'КИТАЙ')
    expect(nctApi.updateRow).not.toHaveBeenCalled()
    expect(nctApi.batch).toHaveBeenCalledTimes(2)
  })
})
