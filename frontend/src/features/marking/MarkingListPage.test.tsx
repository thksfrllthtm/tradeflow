// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { MarkingListPage } from './MarkingListPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn(), createFile: vi.fn(), deleteFile: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }

const files = vi.mocked(markingApi.files)
const createFile = vi.mocked(markingApi.createFile)
const deleteFile = vi.mocked(markingApi.deleteFile)

// «Сейчас» — 28.11.2026 15:00 по местному времени; даты файлов — тоже местные.
const NOW = new Date(2026, 10, 28, 15, 0)
const local = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

const summary = (extra: Partial<MarkingFileSummary> & { id: number; name: string }): MarkingFileSummary => ({
  sheet: '', rows: 1, ready: 1, ask: 0, checked: false, remarks: 0, exportedAt: null, hasSource: true,
  createdByName: 'Alina', createdAt: local(2026, 10, 28, 10, 0), ...extra,
})

// Новые сверху: сегодня (нужно действие), вчера (готово), ранее — нужно действие и выгружено (прошлый год).
const list = (): MarkingFileSummary[] => [
  summary({ id: 12, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 443, ready: 410, ask: 61, checked: true, remarks: 2 }),
  summary({ id: 11, name: 'Ёлки.xlsx', checked: true, createdByName: 'Борис', createdAt: local(2026, 10, 27, 18, 30) }),
  summary({ id: 9, name: 'обувь.xlsx', rows: 5, ready: 5, checked: true, remarks: 1, createdAt: local(2026, 10, 1, 9, 5) }),
  summary({ id: 3, name: 'старый.xls', rows: 5, ready: 5, exportedAt: local(2025, 11, 30, 12, 0), createdByName: '', createdAt: local(2025, 11, 30, 11, 0) }),
]

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  window.history.replaceState(null, '', '/marking')
  files.mockResolvedValue(list())
  deleteFile.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function openList() {
  const user = userEvent.setup()
  render(<MarkingListPage user={admin} onLogout={() => undefined} />)
  await screen.findByRole('link', { name: 'заказ.xlsx' })
  return { user }
}

const row = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLTableRowElement
// Строки таблицы: подзаголовок группы — как есть, файл — имя.
const bodyRows = () => [...document.querySelectorAll('tbody tr')].map((tr) =>
  tr.classList.contains('nct-group') ? `[${tr.textContent}]` : tr.querySelector('a')?.textContent ?? tr.textContent)
const tabs = () => screen.getAllByRole('radio').map((radio) => radio.textContent)
const fileInput = () => document.querySelector('input[type=file]') as HTMLInputElement

describe('MarkingListPage', () => {
  describe('загрузка списка', () => {
    it('пока список грузится — «Загружаем…»', () => {
      files.mockReturnValue(new Promise(() => undefined))

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(screen.getByText('Загружаем…')).toBeTruthy()
    })

    it('ошибка загрузки — текст ошибки', async () => {
      files.mockRejectedValue(new Error('сеть недоступна'))

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
    })

    it('пусто — зона загрузки вместо таблицы, кнопки в шапке нет; файл из зоны уходит на разбор', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(await screen.findByText('Перетащите Excel поставщика сюда')).toBeTruthy()
      expect(screen.queryByRole('table')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Загрузить файл' })).toBeNull()
      expect(document.querySelectorAll('input[type=file]')).toHaveLength(1)
      expect(fileInput().accept).toBe('.xlsx,.xls')
      const upload = new File(['x'], 'новый.xlsx')
      await user.upload(screen.getByLabelText('Excel поставщика'), upload)
      expect(createFile.mock.calls[0][0]).toBe(upload)
    })
  })

  describe('строки', () => {
    it('имя, лист и число строк, ход работы, внимание, статус, кто и когда загрузил', async () => {
      await openList()

      const first = within(row('заказ.xlsx'))
      expect(first.getByText('лист «Лист_1» · 443 строки')).toBeTruthy()
      expect(first.getAllByRole('progressbar').map((bar) => bar.getAttribute('aria-label')))
        .toEqual(['Заполнено 410/443', 'Замечаний: 2', 'Не выгружено'])
      expect(first.getByText('Заполнено 410/443')).toBeTruthy()
      expect(first.getByText('Ждут ответа: 61')).toBeTruthy()
      // «Замечаний: 2» — и подпись полоски проверки, и чип «Внимание».
      expect(first.getAllByText('Замечаний: 2')).toHaveLength(2)
      expect(first.getByText('Нужно действие')).toBeTruthy()
      expect(first.getByText('Alina')).toBeTruthy()
      expect(first.getByText('28.11, 10:00')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' }).getAttribute('href')).toBe('/marking/12')

      // Без листа — только число строк; без вопросов и замечаний — «Всё в порядке».
      const second = within(row('Ёлки.xlsx'))
      expect(second.getByText('1 строка')).toBeTruthy()
      expect(second.getByText('Проверено')).toBeTruthy()
      expect(second.getByText('Всё в порядке')).toBeTruthy()
      expect(second.getByText('Готово к вставке')).toBeTruthy()
      expect(second.getByText('Борис')).toBeTruthy()

      // Выгружен; кто загрузил не известен — прочерк; прошлый год — дата с годом.
      const old = within(row('старый.xls'))
      expect(old.getByText('5 строк')).toBeTruthy()
      expect(old.getByText('Не проверено')).toBeTruthy()
      expect(old.getAllByText('Выгружено')).toHaveLength(2)
      expect(old.getByText('—')).toBeTruthy()
      expect(old.getByText('30.12.2025, 11:00')).toBeTruthy()
    })

    it('группы «Сегодня / Вчера / Ранее» — подзаголовок перед первым файлом группы', async () => {
      await openList()

      expect(bodyRows()).toEqual(['[Сегодня]', 'заказ.xlsx', '[Вчера]', 'Ёлки.xlsx', '[Ранее]', 'обувь.xlsx', 'старый.xls'])
    })

    it('щелчок по строке открывает файл', async () => {
      const { user } = await openList()

      await user.click(within(row('Ёлки.xlsx')).getByText('Борис'))

      expect(window.location.pathname).toBe('/marking/11')
    })

    it('щелчок по имени файла открывает файл', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('link', { name: 'заказ.xlsx' }))

      expect(window.location.pathname).toBe('/marking/12')
    })
  })

  describe('кнопки администратора', () => {
    it('администратору — «Правила маркировок», ведёт на страницу правил', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('button', { name: 'Правила маркировок' }))

      expect(window.location.pathname).toBe('/marking-rules')
    })

    it('маркировщику кнопок «Правила маркировок» и «Решения маркировок» нет', async () => {
      render(<MarkingListPage user={{ ...admin, role: 'marker' }} onLogout={() => undefined} />)
      await screen.findByRole('link', { name: 'заказ.xlsx' })

      expect(screen.queryByRole('button', { name: 'Правила маркировок' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Решения маркировок' })).toBeNull()
    })
  })

  describe('вкладки и поиск', () => {
    it('счётчики вкладок и фильтр по вкладке', async () => {
      const { user } = await openList()

      expect(tabs()).toEqual(['Все4', 'Нужно действие2', 'Готово к вставке1', 'Выгружено1'])

      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['[Сегодня]', 'заказ.xlsx', '[Ранее]', 'обувь.xlsx'])

      await user.click(screen.getByRole('radio', { name: /^Готово к вставке/ }))
      expect(bodyRows()).toEqual(['[Вчера]', 'Ёлки.xlsx'])

      await user.click(screen.getByRole('radio', { name: /^Выгружено/ }))
      expect(bodyRows()).toEqual(['[Ранее]', 'старый.xls'])

      await user.click(screen.getByRole('radio', { name: /^Все/ }))
      expect(bodyRows()).toHaveLength(7)
    })

    it('поиск по имени без учёта регистра и ё/е; ничего не нашлось — сообщение', async () => {
      const { user } = await openList()
      const search = screen.getByRole('searchbox', { name: 'Поиск файлов' })

      await user.type(search, 'ЕЛКИ')
      expect(bodyRows()).toEqual(['[Вчера]', 'Ёлки.xlsx'])
      // Счётчики вкладок — по всему списку, поиск их не меняет.
      expect(tabs()[0]).toBe('Все4')

      await user.clear(search)
      await user.type(search, 'сапоги')
      expect(bodyRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
    })
  })

  describe('загрузка файла', () => {
    const excel = () => new File(['x'], 'новый.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })

    it('«Загрузить файл» сразу открывает окно выбора файла — без отдельного экрана', async () => {
      const { user } = await openList()
      const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

      await user.click(screen.getByRole('button', { name: 'Загрузить файл' }))

      expect(click).toHaveBeenCalledTimes(1)
      expect(click.mock.contexts[0]).toBe(fileInput())
      expect(fileInput().accept).toBe('.xlsx,.xls')
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Маркировки')
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })

    it('выбран файл — во время разбора кнопка недоступна и строка статуса, список виден; после — страница файла', async () => {
      const { user } = await openList()
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      const upload = excel()
      await user.upload(fileInput(), upload)

      expect(createFile).toHaveBeenCalledTimes(1)
      expect(createFile.mock.calls[0][0]).toBe(upload)
      // Значение поля сброшено — тот же файл можно выбрать снова.
      expect(fileInput().value).toBe('')
      const button = screen.getByRole('button', { name: 'Разбираем файл…' }) as HTMLButtonElement
      expect(button.disabled).toBe(true)
      expect(screen.queryByRole('button', { name: 'Загрузить файл' })).toBeNull()
      expect(screen.getByRole('status').textContent)
        .toBe('Разбираем файл «новый.xlsx»: словарь и ИИ подбирают значения — это может занять до двух минут')
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await act(async () => finish({ id: 15 } as MarkingFile))

      expect(window.location.pathname).toBe('/marking/15')
    })

    it('пустой список: во время разбора зона загрузки недоступна', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()
      render(<MarkingListPage user={admin} onLogout={() => undefined} />)
      await screen.findByText('Перетащите Excel поставщика сюда')

      await user.upload(fileInput(), excel())

      expect(screen.getByText('Разбираем файл…')).toBeTruthy()
      expect(fileInput().disabled).toBe(true)
      expect(screen.getByRole('status').textContent).toContain('«новый.xlsx»')
    })

    it('ошибка разбора — Alert под шапкой с крестиком, список виден, кнопка снова доступна', async () => {
      const { user } = await openList()
      createFile.mockRejectedValue(new Error('В файле нет строк с товарами'))

      await user.upload(fileInput(), excel())

      expect((await screen.findByRole('alert')).textContent).toContain('В файле нет строк с товарами')
      expect((screen.getByRole('button', { name: 'Загрузить файл' }) as HTMLButtonElement).disabled).toBe(false)
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await user.click(within(screen.getByRole('alert')).getByRole('button'))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('не Excel — Alert, на сервер не уходит, список виден', async () => {
      await openList()

      fireEvent.change(fileInput(), { target: { files: [new File(['x'], 'фото.png')] } })

      expect((await screen.findByRole('alert')).textContent).toContain('Нужен файл Excel .xlsx или .xls')
      expect(createFile).not.toHaveBeenCalled()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })
  })

  describe('удаление', () => {
    async function removeVia(user: ReturnType<typeof userEvent.setup>, name: string) {
      await user.click(within(row(name)).getByRole('button', { name: 'Действия с файлом' }))
      await user.click(screen.getByRole('menuitem', { name: 'Удалить файл' }))
    }

    it('меню → «Удалить файл» → подтверждение → удалено, список перечитан; файл не открывается', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      const { user } = await openList()
      files.mockResolvedValue(list().filter((item) => item.id !== 12))

      await removeVia(user, 'заказ.xlsx')

      expect(confirm).toHaveBeenCalledWith('Удалить файл «заказ.xlsx»?')
      expect(deleteFile).toHaveBeenCalledWith(12)
      expect(files).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('link', { name: 'заказ.xlsx' })).toBeNull()
      expect(tabs()[0]).toBe('Все3')
      expect(window.location.pathname).toBe('/marking')
    })

    it('отказ от подтверждения — ничего не удалено', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false)
      const { user } = await openList()

      await removeVia(user, 'заказ.xlsx')

      expect(deleteFile).not.toHaveBeenCalled()
      expect(files).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')
    })

    it('ошибка удаления — сообщение, строка на месте', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      deleteFile.mockRejectedValue(new Error('нет доступа'))
      const { user } = await openList()

      await removeVia(user, 'заказ.xlsx')

      expect(await screen.findByText('нет доступа')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })
  })
})
