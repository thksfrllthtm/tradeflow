// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { takeAutoFit } from '@/features/goods/lib/autoFit'
import { User } from '@/shared/types/user'
import { GloveParseResult, GloveRow, glovesApi } from './glovesApi'
import { GlovesPage } from './GlovesPage'
import { createGloveEstimate } from './lib/createGloveEstimate'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./glovesApi', () => ({ glovesApi: { parse: vi.fn(), check: vi.fn(), saveModels: vi.fn(), documents: vi.fn() } }))
vi.mock('./lib/createGloveEstimate', () => ({ createGloveEstimate: vi.fn() }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const api = vi.mocked(glovesApi)
const user: User = { id: 1, name: '', email: 'user@example.com', role: 'invoicer' }
const names = [{ name: 'Перчатки резиновые', code: '4015190000' }, { name: 'Перчатки ПВХ', code: '3926200000' }]
const row = (extra: Partial<GloveRow>): GloveRow => ({ no: '1', model: '红玫瑰', places: '280', pairsPerPlace: '400', pairs: '112000', placeKg: '38', grossKg: '10640', packText: '', brand: '', savedBrand: '', ...names[0], known: true, glovePhoto: 'data:a', packPhoto: '', ...extra })
const wagon = { lines: [], total: null }
const parsed = (extra: Partial<GloveParseResult> = {}): GloveParseResult => ({
  rows: [row({}), row({ no: '2', model: 'K点', name: '', code: '', known: false })], names, wagon, warnings: ['Итог файла не сходится'], ...extra,
})
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const select = (model: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: `Наименование и код, ${model}` })

async function read(result: GloveParseResult) {
  api.parse.mockResolvedValue(result)
  render(<GlovesPage user={user} onLogout={() => undefined} />)
  expect(button('Прочитать файлы').disabled).toBe(true)
  await userEvent.upload(screen.getByLabelText('Файл поставщика'), new File(['x'], 'детали.xlsx'))
  await userEvent.click(button('Прочитать файлы'))
  await screen.findByRole('table')
}

beforeEach(() => {
  vi.resetAllMocks()
  takeAutoFit(7)
  window.history.replaceState(null, '', '/gloves')
  api.check.mockResolvedValue([])
  api.saveModels.mockResolvedValue()
  vi.mocked(createGloveEstimate).mockResolvedValue(7)
})
afterEach(cleanup)

describe('GlovesPage', () => {
  it('после чтения — таблица и предупреждения; смета доступна, когда у всех строк выбрано наименование', async () => {
    api.check.mockResolvedValueOnce(['Резиновые: мест 280, в вагоне 300'])
    await read(parsed())
    expect(screen.getByText('112 000', { selector: 'tr:first-child td' })).toBeTruthy()
    expect(select('红玫瑰').selectedOptions[0].textContent).toBe('4015190000 — Перчатки резиновые')
    expect(select('K点').value).toBe('')
    expect(screen.getAllByText('новая модель')).toHaveLength(1)
    expect(screen.getByText('Итог файла не сходится')).toBeTruthy()
    expect(await screen.findByText('Резиновые: мест 280, в вагоне 300')).toBeTruthy()
    expect(button('Создать смету').disabled).toBe(true)

    await userEvent.selectOptions(select('K点'), '3926200000 — Перчатки ПВХ')
    expect(button('Создать смету').disabled).toBe(false)
    // Код сменился — сверка заново, уже с ним.
    await waitFor(() => expect(api.check).toHaveBeenCalledTimes(2))
    expect(api.check.mock.calls[1][0][1]).toEqual({ code: '3926200000', places: '280', pairs: '112000', grossKg: '10640' })
  })

  it('без файла вагона — одно предупреждение, сверка не запрашивается; подсказка ИИ выбрана сразу', async () => {
    const suggestion = { name: 'Перчатки нитриловые', code: '4015199000', why: 'на фото нитрил' }
    await read(parsed({ wagon: null, warnings: [], rows: [row({ name: '', code: '', known: false, suggestion })] }))
    expect(screen.getByText('Файл вагона не загружен — сверка не сделана')).toBeTruthy()
    expect(select('红玫瑰').selectedOptions[0].textContent).toBe('4015199000 — Перчатки нитриловые')
    expect(screen.getByText('на фото нитрил')).toBeTruthy()
    expect(button('Создать смету').disabled).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(api.check).not.toHaveBeenCalled()
  })

  it('«Создать смету»: модели в справочник, смета, переход на неё', async () => {
    await read(parsed({ wagon: null, rows: [row({})] }))
    await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-61')
    await userEvent.type(screen.getByLabelText('Касса, USD'), '11000')
    await userEvent.type(screen.getByLabelText('Марка, 红玫瑰'), 'HUALU')
    await userEvent.click(button('Создать смету'))
    await waitFor(() => expect(window.location.pathname).toBe('/estimates/goods/7'))
    expect(api.saveModels).toHaveBeenCalledWith([{ model: '红玫瑰', ...names[0], brand: 'HUALU' }])
    expect(createGloveEstimate).toHaveBeenCalledWith([expect.objectContaining({ brand: 'HUALU' })], expect.objectContaining({ number: 'GL-61', cashUsd: '11000', deliveryUsd: '840', wagon: '' }))
    // Цены в новой смете подберутся сами.
    expect(takeAutoFit(7)).toBe(true)
  })

  it('в справочник уходят только новые и изменённые модели', async () => {
    await read(parsed({ wagon: null, rows: [
      row({ model: 'без правок', brand: ' HUALU ', savedBrand: 'HUALU' }), row({ model: 'другое имя' }),
      row({ model: 'новая', name: '', code: '', known: false, suggestion: { ...names[1], why: '' } }), row({ model: 'другая марка', brand: 'XINDA', savedBrand: 'HUALU' }),
    ] }))
    await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-61')
    await userEvent.type(screen.getByLabelText('Касса, USD'), '11000')
    await userEvent.selectOptions(select('другое имя'), '3926200000 — Перчатки ПВХ')
    await userEvent.click(button('Создать смету'))
    await waitFor(() => expect(window.location.pathname).toBe('/estimates/goods/7'))
    expect(api.saveModels.mock.calls).toEqual([[[
      { model: 'другое имя', ...names[1], brand: '' }, { model: 'новая', ...names[1], brand: '' }, { model: 'другая марка', ...names[0], brand: 'XINDA' },
    ]]])
  })

  it('все модели известны и не менялись — справочник не трогается; «无品牌» в файле марку справочника не стирает', async () => {
    await read(parsed({ wagon: null, rows: [row({}), row({ model: 'без марки в файле', packText: '无品牌', brand: '', savedBrand: 'КАПКАН' })] }))
    await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-61')
    await userEvent.type(screen.getByLabelText('Касса, USD'), '11000')
    await userEvent.click(button('Создать смету'))
    await waitFor(() => expect(window.location.pathname).toBe('/estimates/goods/7'))
    expect(api.saveModels).not.toHaveBeenCalled()
  })

  it('файл вагона можно убрать: сверки с ним нет, в чтение он не уходит; у файла поставщика кнопки нет', async () => {
    await read(parsed())
    expect(screen.queryByRole('button', { name: 'Убрать файл' })).toBeNull()
    await userEvent.upload(screen.getByLabelText('Файл вагона'), new File(['x'], 'вагон.xls'))
    await userEvent.click(button('Прочитать файлы'))
    await screen.findByRole('table')
    expect(api.parse.mock.calls[1][1]?.name).toBe('вагон.xls')

    const openPicker = vi.fn()
    screen.getByLabelText('Файл вагона').addEventListener('click', openPicker)
    await userEvent.click(button('Убрать файл'))
    expect(openPicker).not.toHaveBeenCalled()
    expect(screen.queryByText('вагон.xls')).toBeNull()
    expect(screen.getByText('Перетащите файл .xls / .xlsx или нажмите')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    await userEvent.click(button('Прочитать файлы'))
    await screen.findByRole('table')
    expect(api.parse.mock.calls[2][1]).toBeNull()
  })

  it('ошибка создания показана, кнопка снова доступна', async () => {
    vi.mocked(createGloveEstimate).mockRejectedValue(new Error('Курс недоступен'))
    await read(parsed({ wagon: null, rows: [row({})] }))
    await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-61')
    await userEvent.type(screen.getByLabelText('Касса, USD'), '0')
    await userEvent.click(button('Создать смету'))
    expect(await screen.findByText('Укажите кассу числом больше нуля')).toBeTruthy()
    expect(api.saveModels).not.toHaveBeenCalled()

    await userEvent.type(screen.getByLabelText('Касса, USD'), '11000')
    await userEvent.click(button('Создать смету'))
    expect(await screen.findByText('Курс недоступен')).toBeTruthy()
    expect(takeAutoFit(7)).toBe(false)
    expect(button('Создать смету').disabled).toBe(false)
  })
})
