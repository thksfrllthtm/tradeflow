// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoodsEstimate, GoodsItemInput, GoodsParseResult } from '@/shared/types/goods'
import { goodsEstimatesApi } from '../goodsEstimatesApi'
import { emptyMapping } from '../lib/importMapping'
import { emptyItem } from '../lib/rowActions'
import { GoodsCalculator } from './GoodsCalculator'

// Путь «Файл» → «Проверка строк»: пока из файла ничего не выбрано, на проверку не попасть. Сеть подменена;
// вместо листов Jspreadsheet — выбор колонки кнопкой и список строк.
vi.mock('../goodsEstimatesApi', () => ({ goodsEstimatesApi: { get: vi.fn(), patchDraft: vi.fn(), parseXlsx: vi.fn(), usdRate: vi.fn() } }))
vi.mock('../agent/useAgentRows', () => ({ useAgentRows: () => ({ statuses: {}, refresh: () => undefined }) }))
vi.mock('../agent/useAgentBatch', () => ({ useAgentBatch: () => ({ progress: null, start: () => undefined }) }))
vi.mock('../hooks/useRowDecisions', () => ({ useRowDecisions: () => ({ refresh: () => undefined }) }))
vi.mock('../components/ImportStep/ExcelPreview', () => ({
  ExcelPreview: ({ headers, onFieldChange }: { headers: string[]; onFieldChange: (column: string, field: string) => void }) =>
    <>{headers.map((header) => <button type="button" key={header} onClick={() => onFieldChange(header, 'name')}>Колонка {header}</button>)}</>,
}))
vi.mock('../components/ReviewStep/ReviewStep', () => ({
  ReviewStep: ({ header, items }: { header: React.ReactNode; items: GoodsItemInput[] }) => <>
    {header}
    <ul aria-label="Строки">{items.map((item) => <li key={item.id}>{item.name || 'пусто'}|{item.photoUrls?.join(',')}</li>)}</ul>
  </>,
}))

const api = vi.mocked(goodsEstimatesApi)
const ref = '/api/photos/a.jpg'
const placeholder = (sourceRow: number, extra: Partial<GoodsItemInput> = {}): GoodsItemInput => ({ ...emptyItem(`old-${sourceRow}`, '0.3'), sourceRow, ...extra })
// Файл: в колонке A названия, колонка B пустая.
const fileRows = (names: string[]) => names.map((name, index) => ({ sourceRow: index + 1, included: true, values: { A: name, B: '' } }))
const parsed = (names: string[]): GoodsParseResult => ({ sheets: [{ name: 'Лист1', rows: names.length }], headers: ['A', 'B'], rows: fileRows(names), images: [{ sourceRow: 1, mimeType: 'image/png', data: 'AAA' }] })
const confirmed = vi.fn(() => true)

function serverHas(items: GoodsItemInput[], names: string[] = []) {
  const source = names.length ? { filename: 'старый.xlsx', signature: 's', sheet: 'Лист1', headerRow: 0, dataStartRow: 1, headers: ['A', 'B'], rows: fileRows(names), mapping: emptyMapping() } : undefined
  const summary = { id: 5, name: 'Инвойс 5', client: '', assessmentDate: '2026-12-22', status: 'Черновик', createdAt: '2026-12-22T08:00:00Z', updatedAt: '2026-12-22T08:00:00Z' }
  api.get.mockResolvedValue({ ...summary, input: { usdKzt: '500', items, source } } as unknown as GoodsEstimate)
  api.patchDraft.mockResolvedValue(summary)
}
const ensureName = vi.fn(async () => true)
async function open() {
  render(<GoodsCalculator estimateId={5} ensureName={ensureName} headerSlot={null} />)
  await screen.findByRole('navigation', { name: 'Этапы расчёта товаров' })
}
function upload(names: string[], fileName = 'товары.xlsx') {
  api.parseXlsx.mockResolvedValueOnce(parsed(names))
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], fileName)] } })
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const review = () => button(/Проверка строк/)
const apply = () => button(/Применить и перейти/)
const lines = () => screen.getAllByRole('listitem').map((line) => line.textContent)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  confirmed.mockReturnValue(true)
  ensureName.mockResolvedValue(true)
  vi.stubGlobal('confirm', confirmed)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('на «Проверку строк» — только с выбранными данными', () => {
  it('файл загружен, колонки не назначены: этап и кнопка закрыты; первое «Применить» — без вопроса, с фото из файла', async () => {
    serverHas([])
    await open()
    upload(['Ложка', 'Вилка'])
    await screen.findByRole('button', { name: 'Колонка A' })
    expect(review().disabled).toBe(true)
    expect(apply().disabled).toBe(true)

    await userEvent.click(button('Колонка A'))
    await userEvent.click(apply())
    await waitFor(() => expect(lines()).toEqual(['Ложка|data:image/png;base64,AAA', 'Вилка|']))
    expect(confirmed).not.toHaveBeenCalled()
  })

  it('название не введено — файл не отправляется и строки не применяются', async () => {
    serverHas([placeholder(1)], ['Ложка'])
    ensureName.mockResolvedValue(false)
    await open()
    upload(['Вилка'])
    await waitFor(() => expect(ensureName).toHaveBeenCalledWith('товары.xlsx', 'Сохранить и загрузить'))
    await userEvent.click(button('Колонка A'))
    await userEvent.click(apply())
    expect(ensureName).toHaveBeenLastCalledWith('старый.xlsx', 'Сохранить и продолжить')
    expect(api.parseXlsx).not.toHaveBeenCalled()
    expect(review().disabled).toBe(true)
  })

  it('перезагрузка с заготовками открывает этап «Файл»; пустая колонка — ошибка без перехода; фото берутся из заготовок', async () => {
    serverHas([placeholder(1, { photoUrl: ref, photoUrls: [ref] }), placeholder(2)], ['Ложка', 'Вилка'])
    await open()
    expect(button(/Файл/).getAttribute('aria-current')).toBe('step')
    expect(review().disabled).toBe(true)

    await userEvent.click(button('Колонка B'))
    await userEvent.click(apply())
    expect(await screen.findByText('В выбранных колонках пусто — выберите другие')).toBeTruthy()
    expect(review().disabled).toBe(true)

    await userEvent.click(button('Колонка A'))
    await userEvent.click(apply())
    await waitFor(() => expect(lines()).toEqual([`Ложка|${ref}`, 'Вилка|']))
    expect(confirmed).not.toHaveBeenCalled()
  })

  it('второй файл не портит готовые строки: они остаются до «Применить», а «Применить» спрашивает', async () => {
    serverHas([placeholder(1, { name: 'Ложка' })], ['Ложка'])
    await open()
    expect(lines()).toEqual(['Ложка|'])
    await userEvent.click(button(/Файл/))
    upload(['Нож', 'Кружка'], 'второй.xlsx')
    await waitFor(() => expect(screen.getByText('второй.xlsx')).toBeTruthy())
    await userEvent.click(review())
    expect(lines()).toEqual(['Ложка|'])

    await userEvent.click(button(/Файл/))
    await userEvent.click(button('Колонка A'))
    confirmed.mockReturnValueOnce(false)
    await userEvent.click(apply())
    expect(confirmed).toHaveBeenCalledTimes(1)
    await userEvent.click(apply())
    await waitFor(() => expect(lines()).toEqual(['Нож|data:image/png;base64,AAA', 'Кружка|']))
  })

  it('«Строка вручную» убирает заготовки файла', async () => {
    serverHas([placeholder(1), placeholder(2)], ['Ложка', 'Вилка'])
    await open()
    await userEvent.click(button('Строка вручную'))
    expect(lines()).toEqual(['пусто|'])
    expect(review().disabled).toBe(false)
  })
})
