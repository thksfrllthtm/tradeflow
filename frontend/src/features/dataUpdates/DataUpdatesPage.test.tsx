// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkingAISettings, markingApi } from '@/features/marking/markingApi'
import { MarkingAICard } from './DataUpdatesPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('@/features/marking/markingApi', () => ({ markingApi: { aiSettings: vi.fn(), changeAiSettings: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const settings = (): MarkingAISettings => ({
  first: { name: 'claude-sonnet-5-5', enabled: true, available: true, models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  second: { name: 'deepseek-v4-pro', enabled: false, available: true, models: ['deepseek-flash', 'deepseek-v4-pro'] },
})

beforeEach(() => {
  vi.mocked(markingApi.aiSettings).mockResolvedValue(settings())
  vi.mocked(markingApi.changeAiSettings).mockImplementation(async () => settings())
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('MarkingAICard', () => {
  it('заголовки блоков; бейдж «Включена» только у включённой модели', async () => {
    vi.mocked(markingApi.aiSettings).mockResolvedValue({ ...settings(),
      photo: { name: 'claude-sonnet-5-5', enabled: false, available: true, models: ['claude-sonnet-5-5'] } })
    render(<MarkingAICard />)

    expect(await screen.findByText('Разбор файла · модель 1')).toBeTruthy()
    expect(screen.getByText('Разбор файла · модель 2')).toBeTruthy()
    expect(screen.getByText('Вид обуви и цвет по фото')).toBeTruthy()
    expect(screen.getAllByText('Включена')).toHaveLength(1)
    expect(screen.getByText('Разбор файла · модель 1').querySelector('.badge')?.textContent).toBe('Включена')
    expect(screen.queryByText('Выключена')).toBeNull()
    expect(screen.getAllByText('Отвечает на спорные ячейки при загрузке файла')).toHaveLength(2)
  })

  it('выбор модели — текущие переключатели и модель этого слота', async () => {
    render(<MarkingAICard />)
    const select = await screen.findByLabelText('Вторая модель: выбор') as HTMLSelectElement
    expect(select.value).toBe('deepseek-v4-pro')
    expect([...select.options].map((option) => option.text)).toEqual(['DeepSeek Flash', 'DeepSeek Pro'])

    fireEvent.change(select, { target: { value: 'deepseek-flash' } })

    await waitFor(() => expect(markingApi.changeAiSettings).toHaveBeenCalledWith(true, false, { secondModel: 'deepseek-flash' }))
    expect(markingApi.changeAiSettings).toHaveBeenCalledTimes(1)
  })

  it('модели из окружения нет в списке — она добавлена и выбрана', async () => {
    vi.mocked(markingApi.aiSettings).mockResolvedValue({ ...settings(), first: { ...settings().first, name: 'claude-custom' } })
    render(<MarkingAICard />)
    const select = await screen.findByLabelText('Первая модель: выбор') as HTMLSelectElement

    expect(select.value).toBe('claude-custom')
    expect([...select.options].map((option) => option.value)).toEqual(['claude-custom', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])
  })

  it('щелчок по списку не переключает галочку', async () => {
    render(<MarkingAICard />)
    const select = await screen.findByLabelText('Первая модель: выбор')

    fireEvent.click(select)

    expect((screen.getByLabelText('Первая модель') as HTMLInputElement).checked).toBe(true)
    expect(markingApi.changeAiSettings).not.toHaveBeenCalled()
  })

  it('старый сервер без models — название текстом, без списка', async () => {
    const { first, second } = settings()
    vi.mocked(markingApi.aiSettings).mockResolvedValue({ first: { name: first.name, enabled: true, available: true }, second: { name: second.name, enabled: false, available: false } })
    render(<MarkingAICard />)

    expect(await screen.findByText('Claude Sonnet 5.5')).toBeTruthy()
    expect(screen.getByText('DeepSeek Pro')).toBeTruthy()
    expect(screen.getByText('Недоступна: нет ключа')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('недоступный слот — без списка, даже если models есть', async () => {
    vi.mocked(markingApi.aiSettings).mockResolvedValue({ ...settings(), second: { ...settings().second, available: false } })
    render(<MarkingAICard />)

    expect(await screen.findByLabelText('Первая модель: выбор')).toBeTruthy()
    expect(screen.queryByLabelText('Вторая модель: выбор')).toBeNull()
    expect(screen.getByText('DeepSeek Pro')).toBeTruthy()
  })

  describe('вид обуви по фото', () => {
    const withPhoto = (photo: Partial<NonNullable<MarkingAISettings['photo']>> = {}): MarkingAISettings => ({ ...settings(),
      photo: { name: 'claude-sonnet-5-5', enabled: true, available: true, models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], ...photo } })

    it('сервер без photo — пункта нет', async () => {
      render(<MarkingAICard />)

      expect(await screen.findByLabelText('Первая модель')).toBeTruthy()
      expect(screen.queryByLabelText('Вид обуви и цвет по фото')).toBeNull()
      expect(screen.queryByText('Кнопка «Оценить по фото» в файле маркировки')).toBeNull()
    })

    it('пункт виден: галочка, список моделей, подпись', async () => {
      vi.mocked(markingApi.aiSettings).mockResolvedValue(withPhoto())
      render(<MarkingAICard />)

      expect((await screen.findByLabelText('Вид обуви и цвет по фото') as HTMLInputElement).checked).toBe(true)
      const select = screen.getByLabelText('Вид обуви и цвет по фото: выбор') as HTMLSelectElement
      expect(select.value).toBe('claude-sonnet-5-5')
      expect([...select.options].map((option) => option.text)).toEqual(['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Opus 5.5'])
      expect(screen.getByText('Кнопка «Оценить по фото» в файле маркировки')).toBeTruthy()
    })

    it('выключение — photoEnabled: false и текущие слоты', async () => {
      vi.mocked(markingApi.aiSettings).mockResolvedValue(withPhoto())
      render(<MarkingAICard />)

      fireEvent.click(await screen.findByLabelText('Вид обуви и цвет по фото'))

      await waitFor(() => expect(markingApi.changeAiSettings).toHaveBeenCalledWith(true, false, { photoEnabled: false, photoModel: 'claude-sonnet-5-5' }))
      expect(markingApi.changeAiSettings).toHaveBeenCalledTimes(1)
    })

    it('выбор модели — photoModel, галочка текущая', async () => {
      vi.mocked(markingApi.aiSettings).mockResolvedValue(withPhoto())
      render(<MarkingAICard />)

      fireEvent.change(await screen.findByLabelText('Вид обуви и цвет по фото: выбор'), { target: { value: 'claude-haiku-5-5' } })

      await waitFor(() => expect(markingApi.changeAiSettings).toHaveBeenCalledWith(true, false, { photoEnabled: true, photoModel: 'claude-haiku-5-5' }))
    })

    it('модель не настроена — подпись, галочку всё равно можно снять', async () => {
      vi.mocked(markingApi.aiSettings).mockResolvedValue(withPhoto({ available: false }))
      render(<MarkingAICard />)

      expect(await screen.findByText('Недоступна: модель не настроена на сервере')).toBeTruthy()
      expect((screen.getByLabelText('Вид обуви и цвет по фото') as HTMLInputElement).disabled).toBe(false)
      expect(screen.getByLabelText('Вид обуви и цвет по фото: выбор')).toBeTruthy()
    })
  })
})
