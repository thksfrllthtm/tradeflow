// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { takeAutoFit } from '@/features/goods/lib/autoFit'
import { User } from '@/shared/types/user'
import { GloveParseResult, GloveRow, glovesApi } from './glovesApi'
import { GloveNewPage } from './GloveNewPage'
import { createGloveEstimate } from './lib/createGloveEstimate'
import { takeFilesNotice } from './lib/filesNotice'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./glovesApi', () => ({ glovesApi: { parse: vi.fn(), parseWagon: vi.fn(), check: vi.fn(), saveModels: vi.fn(), saveFiles: vi.fn() } }))
vi.mock('./lib/createGloveEstimate', () => ({ createGloveEstimate: vi.fn() }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const api = vi.mocked(glovesApi)
const user: User = { id: 1, name: '', email: 'user@example.com', role: 'invoicer' }
const names = [{ name: 'Перчатки резиновые', code: '4015190000' }, { name: 'Перчатки ПВХ', code: '3926200000' }]
const pvc = 'Перчатки ПВХ — 3926 20 000 0'
const row = (extra: Partial<GloveRow>): GloveRow => ({ no: '1', model: '红玫瑰', places: '280', pairsPerPlace: '400', pairs: '112000', placeKg: '38', grossKg: '10640', packText: '', brand: '', savedBrand: '', ...names[0], known: true, glovePhoto: 'data:a', packPhoto: '', ...extra })
const wagon = { lines: [], total: null }
const parsed = (extra: Partial<GloveParseResult> = {}): GloveParseResult => ({
  rows: [row({}), row({ no: '2', model: 'K点', name: '', code: '', known: false })], names, wagon, warnings: ['Итог файла не сходится'], ...extra,
})
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const select = (model: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: `Наименование, ${model}` })
const detail = new File(['x'], 'детали.xlsx')

async function read(result: GloveParseResult) {
  api.parse.mockResolvedValue(result)
  render(<GloveNewPage user={user} onLogout={() => undefined} />)
  expect(button('Подобрать цены').disabled).toBe(true)
  await userEvent.upload(screen.getByLabelText('Файл поставщика'), detail)
  await screen.findByRole('table')
}
async function fillForm() {
  await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-61')
  await userEvent.type(screen.getByLabelText('Касса, USD'), '11000')
}

beforeEach(() => {
  vi.resetAllMocks()
  takeAutoFit(7)
  takeFilesNotice(7)
  window.history.replaceState(null, '', '/gloves/new')
  api.check.mockResolvedValue([])
  api.saveModels.mockResolvedValue()
  api.saveFiles.mockResolvedValue()
  vi.mocked(createGloveEstimate).mockResolvedValue(7)
})
afterEach(cleanup)

describe('GloveNewPage', () => {
  it('файл читается сразу после выбора; сверка повторяется после смены кода', async () => {
    api.check.mockResolvedValueOnce(['Резиновые: мест 280, в вагоне 300'])
    await read(parsed())
    expect(select('K点').value).toBe('')
    expect(screen.getAllByText('новая')).toHaveLength(1)
    expect(screen.getByText('Итог файла не сходится')).toBeTruthy()
    expect(screen.queryByText('Расхождений нет')).toBeNull()
    expect(await screen.findByText('Резиновые: мест 280, в вагоне 300')).toBeTruthy()

    await userEvent.selectOptions(select('K点'), pvc)
    await waitFor(() => expect(api.check).toHaveBeenCalledTimes(2))
    expect(api.check.mock.calls[1][0][1]).toEqual({ code: '3926200000', places: '280', pairs: '112000', grossKg: '10640' })
    expect(await screen.findByText('Расхождений нет')).toBeTruthy()
  })

  it('файл вагона после строк: читается только он, правки строк остаются; убрать — без повторного чтения', async () => {
    api.parseWagon.mockResolvedValue(wagon)
    await read(parsed({ wagon: null }))
    expect(screen.getByText('Файл вагона не загружен — сверки не будет')).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Марка, 红玫瑰'), 'HUALU')
    await userEvent.upload(screen.getByLabelText('Файл вагона'), new File(['x'], 'вагон.xls'))
    expect(await screen.findByText('Расхождений нет')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Марка, 红玫瑰').value).toBe('HUALU')

    await userEvent.click(button('Убрать файл'))
    expect(screen.getByText('Файл вагона не загружен — сверки не будет')).toBeTruthy()
    expect(api.parse).toHaveBeenCalledTimes(1)
  })

  it('подсказка ИИ у новой модели выбрана сразу', async () => {
    const suggestion = { name: 'Перчатки нитриловые', code: '4015199000', why: 'на фото нитрил' }
    await read(parsed({ wagon: null, rows: [row({ name: '', code: '', known: false, suggestion })] }))
    expect(select('红玫瑰').selectedOptions[0].textContent).toBe('Перчатки нитриловые — 4015 19 900 0')
    expect(screen.getByText('Подсказка ИИ: на фото нитрил')).toBeTruthy()
  })

  it('«Подобрать цены»: модели, партия с файлом вагона, исходные файлы, страница партии с автоподбором', async () => {
    await read(parsed({ rows: [row({})] }))
    await fillForm()
    await userEvent.type(screen.getByLabelText('Марка, 红玫瑰'), 'HUALU')
    await userEvent.click(button('Подобрать цены'))
    await waitFor(() => expect(window.location.pathname).toBe('/gloves/7'))
    expect(api.saveModels).toHaveBeenCalledWith([{ model: '红玫瑰', ...names[0], brand: 'HUALU' }])
    expect(createGloveEstimate).toHaveBeenCalledWith([expect.objectContaining({ brand: 'HUALU' })], expect.objectContaining({ number: 'GL-61', cashUsd: '11000', deliveryUsd: '840', wagon: '' }), wagon)
    expect(api.saveFiles).toHaveBeenCalledWith(7, detail, null)
    expect(takeAutoFit(7)).toBe(true)
    expect(takeFilesNotice(7)).toBe('')
  })

  it('исходные файлы не сохранились — партия остаётся, причина передаётся на её страницу', async () => {
    api.saveFiles.mockRejectedValue(new Error('Файл больше 64 МБ'))
    await read(parsed({ wagon: null, rows: [row({})] }))
    await fillForm()
    await userEvent.click(button('Подобрать цены'))
    await waitFor(() => expect(window.location.pathname).toBe('/gloves/7'))
    expect(takeFilesNotice(7)).toBe('Файл больше 64 МБ')
    expect(api.saveFiles).toHaveBeenCalledTimes(2)
  })

  it('исходные файлы сохранились со второй попытки — страница партии открывается без замечания', async () => {
    api.saveFiles.mockRejectedValueOnce(new Error('Нет связи'))
    await read(parsed({ wagon: null, rows: [row({})] }))
    await fillForm()
    await userEvent.click(button('Подобрать цены'))
    await waitFor(() => expect(window.location.pathname).toBe('/gloves/7'))
    expect(api.saveFiles.mock.calls).toEqual([[7, detail, null], [7, detail, null]])
    expect(takeFilesNotice(7)).toBe('')
    expect(takeAutoFit(7)).toBe(true)
  })

  it.each(['создаётся смета', 'сохраняются файлы'])('ушли со страницы, пока %s: на партию не возвращает, автоподбора нет', async (stage) => {
    let finish = () => {}
    if (stage === 'создаётся смета') vi.mocked(createGloveEstimate).mockReturnValue(new Promise((resolve) => { finish = () => resolve(7) }))
    else api.saveFiles.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await read(parsed({ wagon: null, rows: [row({})] }))
    await fillForm()
    await userEvent.click(button('Подобрать цены'))
    await waitFor(() => expect(stage === 'создаётся смета' ? createGloveEstimate : api.saveFiles).toHaveBeenCalledTimes(1))
    cleanup()
    window.history.replaceState(null, '', '/decisions')
    finish()
    await waitFor(() => expect(api.saveFiles).toHaveBeenCalledTimes(1))
    // Дальше в цепочке только промисы: к следующей задаче браузера она закончена.
    await new Promise((resolve) => setTimeout(resolve))
    expect(window.location.pathname).toBe('/decisions')
    expect(takeAutoFit(7)).toBe(false)
  })

  it('в справочник уходят только новые и изменённые модели; «无品牌» в файле марку справочника не стирает', async () => {
    await read(parsed({ wagon: null, rows: [
      row({ model: 'без правок', brand: ' HUALU ', savedBrand: 'HUALU' }), row({ model: 'другое имя' }), row({ model: 'без марки в файле', packText: '无品牌', savedBrand: 'КАПКАН' }),
      row({ model: 'новая модель', name: '', code: '', known: false, suggestion: { ...names[1], why: '' } }), row({ model: 'другая марка', brand: 'XINDA', savedBrand: 'HUALU' }),
    ] }))
    await fillForm()
    await userEvent.selectOptions(select('другое имя'), pvc)
    await userEvent.click(button('Подобрать цены'))
    await waitFor(() => expect(window.location.pathname).toBe('/gloves/7'))
    expect(api.saveModels.mock.calls).toEqual([[[
      { model: 'другое имя', ...names[1], brand: '' }, { model: 'новая модель', ...names[1], brand: '' }, { model: 'другая марка', ...names[0], brand: 'XINDA' },
    ]]])
  })

  it('незаполненное и ошибка создания — рядом с кнопкой, кнопка снова доступна', async () => {
    vi.mocked(createGloveEstimate).mockRejectedValue(new Error('Курс недоступен'))
    await read(parsed({ wagon: null }))
    await userEvent.click(button('Подобрать цены'))
    expect(screen.getByRole('alert').textContent).toBe('Укажите номер инвойса')
    await fillForm()
    await userEvent.click(button('Подобрать цены'))
    expect(screen.getByRole('alert').textContent).toBe('Выберите наименование и код у всех строк')
    expect(api.saveModels).not.toHaveBeenCalled()

    await userEvent.selectOptions(select('K点'), pvc)
    await userEvent.click(button('Подобрать цены'))
    expect(await screen.findByText('Курс недоступен')).toBeTruthy()
    expect(takeAutoFit(7)).toBe(false)
    expect(button('Подобрать цены').disabled).toBe(false)
  })
})
