// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { User } from '@/shared/types/user'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { MarkingListPage } from './MarkingListPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn(), createFile: vi.fn(), deleteFile: vi.fn(), setClient: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const marker: User = { ...admin, role: 'marker' }

const files = vi.mocked(markingApi.files)
const createFile = vi.mocked(markingApi.createFile)
const deleteFile = vi.mocked(markingApi.deleteFile)
const setClient = vi.mocked(markingApi.setClient)

// «Сейчас» — 28.11.2026 15:00 по местному времени; даты файлов — тоже местные.
const NOW = new Date(2026, 10, 28, 15, 0)
const local = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

const summary = (extra: Partial<MarkingFileSummary> & { id: number; name: string }): MarkingFileSummary => ({
  client: 'ТОО Ромашка', sheet: '', rows: 1, ready: 1, ask: 0, checked: false, remarks: 0, checkedRows: 0, sent: 0, processing: 0, received: 0,
  exportedAt: null, hasSource: true, createdByName: 'Alina', createdAt: local(2026, 10, 28, 10, 0), ...extra,
})

// Новые сверху: нужно действие; в работе без клиента; на модерации; маркировки получены (прошлый год).
const list = (): MarkingFileSummary[] => [
  summary({ id: 12, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 443, ready: 410, ask: 61, checked: true, remarks: 2 }),
  summary({ id: 11, name: 'Ёлки.xlsx', client: '', rows: 316, ready: 316, createdByName: 'Борис', createdAt: local(2026, 10, 27, 18, 30) }),
  summary({ id: 9, name: 'обувь.xlsx', client: 'ИП Сёмин', rows: 316, ready: 316, checkedRows: 316, sent: 6, createdAt: local(2026, 10, 1, 9, 5) }),
  summary({ id: 3, name: 'старый.xls', rows: 5, ready: 5, checkedRows: 5, sent: 5, processing: 5, received: 5, createdByName: '',
    createdAt: local(2025, 11, 30, 11, 0) }),
]
// Много заказов — для страниц: «Заказ N.xlsx», новые сверху.
const many = (count: number) => Array.from({ length: count }, (_, index) => summary({ id: count - index, name: `Заказ ${count - index}.xlsx` }))

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  window.history.replaceState(null, '', '/marking')
  files.mockResolvedValue(list())
  deleteFile.mockResolvedValue(undefined)
  setClient.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function openList(user: User = admin, first = 'заказ.xlsx') {
  const actor = userEvent.setup()
  render(<ConfirmProvider><MarkingListPage user={user} onLogout={() => undefined} /></ConfirmProvider>)
  await screen.findByRole('link', { name: first })
  return { user: actor }
}

const row = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLTableRowElement
// Имена файлов в строках таблицы по порядку; пустая таблица — текст строки.
const bodyRows = () => [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('a')?.textContent ?? tr.textContent)
const numbers = () => [...document.querySelectorAll('tbody td.mkl-num-col')].map((td) => td.textContent)
const tabs = () => screen.getAllByRole('radio').map((radio) => radio.textContent)
const totals = () => [...document.querySelectorAll('.mkl-totals p')].map((cell) => [cell.textContent, cell.querySelector('b')?.className ?? ''])
const stageStates = (name: string) => [...row(name).querySelectorAll('td.mkl-stages-col li')].map((stage) => stage.className)
const stageCounts = (name: string) => [...row(name).querySelectorAll('.mkl-stage-count')].map((count) => count.textContent)
const excel = () => new File(['x'], 'новый.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })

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

    it('пусто — зона загрузки вместо таблицы, кнопки в шапке нет; файл из зоны открывает окно заказа — остаётся клиент', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(await screen.findByText('Перетащите Excel поставщика сюда')).toBeTruthy()
      expect(screen.queryByRole('table')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Создать заказ на маркировку' })).toBeNull()
      const upload = excel()
      await user.upload(screen.getByLabelText('Excel поставщика'), upload)

      const dialog = within(screen.getByRole('dialog', { name: 'Создать заказ на маркировку' }))
      expect(dialog.getByText('новый.xlsx')).toBeTruthy()
      expect(createFile).not.toHaveBeenCalled()
      await user.type(dialog.getByRole('combobox', { name: 'Клиент' }), 'ТОО Ромашка')
      await user.click(dialog.getByRole('button', { name: 'Создать заказ' }))
      expect(createFile).toHaveBeenCalledWith(upload, 'ТОО Ромашка')
    })

    it('пусто: не Excel в зоне — окно с сообщением, файла нет', async () => {
      files.mockResolvedValue([])
      render(<MarkingListPage user={admin} onLogout={() => undefined} />)
      await screen.findByText('Перетащите Excel поставщика сюда')

      fireEvent.change(screen.getByLabelText('Excel поставщика'), { target: { files: [new File(['x'], 'фото.png')] } })

      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.getByRole('alert').textContent).toBe('Нужен файл Excel .xlsx или .xls')
      expect(dialog.queryByText('фото.png')).toBeNull()
    })
  })

  describe('полоса цифр', () => {
    it('по всем заказам: всего, нужно действие, строк ждут ответа (сумма rows − ready), маркировки получены', async () => {
      const { user } = await openList()

      expect(totals()).toEqual([
        ['4 всего заказов', ''], ['1 нужно действие', 'warn'], ['33 строки ждут ответа', 'error'], ['1 маркировки получены', 'ok'],
      ])
      // Вкладка и поиск цифры не меняют.
      await user.click(screen.getByRole('radio', { name: /^На модерации/ }))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'обувь')
      expect(totals()[0][0]).toBe('4 всего заказов')
    })

    it('нечего делать — цифры без цвета предупреждения и ошибки', async () => {
      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx' })])
      await openList(admin, 'один.xlsx')

      expect(totals()).toEqual([['1 всего заказов', ''], ['0 нужно действие', ''], ['0 строк ждут ответа', ''], ['0 маркировки получены', 'ok']])
    })

    it('«строка ждёт» / «строки ждут» / «строк ждут» — по числу', async () => {
      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 2, ready: 1 })])
      await openList(admin, 'один.xlsx')
      expect(totals()[2][0]).toBe('1 строка ждёт ответа')
      cleanup()

      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 5, ready: 1 })])
      await openList(admin, 'один.xlsx')
      expect(totals()[2][0]).toBe('4 строки ждут ответа')
      cleanup()

      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 11, ready: 0 })])
      await openList(admin, 'один.xlsx')
      expect(totals()[2][0]).toBe('11 строк ждут ответа')
    })
  })

  describe('строки', () => {
    it('столбцы: №, Клиент, Файл, Ход работы с подписями пяти этапов, Внимание, Статус, удаление', async () => {
      await openList()

      const heads = screen.getAllByRole('columnheader')
      expect(heads.map((head) => head.firstChild?.textContent ?? '')).toEqual(['№', 'Клиент', 'Файл', 'Ход работы — 5 этапов, слева направо', 'Внимание', 'Статус', ''])
      expect([...heads[3].querySelectorAll('li')].map((label) => label.textContent))
        .toEqual(['1. Заполнено', '2. Проверено программой', '3. Отправлено на модерацию', '4. На обработке системой', '5. Маркировки получены'])
      expect(heads[6].getAttribute('aria-label')).toBe('Удаление')
    })

    it('№ по порядку, клиент, файл со строкой «лист · строки · дата · сотрудник» (администратору)', async () => {
      await openList()

      expect(numbers()).toEqual(['1', '2', '3', '4'])
      const first = within(row('заказ.xlsx'))
      expect(first.getByText('ТОО Ромашка')).toBeTruthy()
      expect(first.getByText('лист «Лист_1» · 443 строки · 28.11, 10:00 · Alina')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' }).getAttribute('href')).toBe('/marking/12')
      // Без листа; сотрудник не известен; прошлый год — дата с годом.
      expect(within(row('Ёлки.xlsx')).getByText('316 строк · 27.11, 18:30 · Борис')).toBeTruthy()
      expect(within(row('старый.xls')).getByText('5 строк · 30.12.2025, 11:00')).toBeTruthy()
    })

    it('не администратору — имени сотрудника в строке файла нет', async () => {
      await openList(marker)

      expect(within(row('заказ.xlsx')).getByText('лист «Лист_1» · 443 строки · 28.11, 10:00')).toBeTruthy()
      expect(within(row('Ёлки.xlsx')).getByText('316 строк · 27.11, 18:30')).toBeTruthy()
      expect(screen.queryByText(/Борис/)).toBeNull()
    })

    it('ход работы: пройденные, текущий с остатком или «не начато», ещё не дошли', async () => {
      await openList()

      expect(stageStates('заказ.xlsx')).toEqual(['current', 'todo', 'todo', 'todo', 'todo'])
      expect(stageCounts('заказ.xlsx')).toEqual(['410/443осталось 33', '0/443', '0/443', '0/443', '0/443'])

      expect(stageStates('Ёлки.xlsx')).toEqual(['done', 'current', 'todo', 'todo', 'todo'])
      expect(stageCounts('Ёлки.xlsx')).toEqual(['316/316', '0/316не начато', '0/316', '0/316', '0/316'])

      expect(stageStates('обувь.xlsx')).toEqual(['done', 'done', 'current', 'todo', 'todo'])
      expect(stageCounts('обувь.xlsx')[2]).toBe('6/316осталось 310')
      // Полоски — с подписью этапа и счётчиком.
      expect(within(row('обувь.xlsx')).getAllByRole('progressbar').map((bar) => bar.getAttribute('aria-label'))).toEqual([
        '1. Заполнено: 316/316', '2. Проверено программой: 316/316', '3. Отправлено на модерацию: 6/316',
        '4. На обработке системой: 0/316', '5. Маркировки получены: 0/316',
      ])

      expect(stageStates('старый.xls')).toEqual(['done', 'done', 'done', 'done', 'done'])
    })

    it('внимание: «Ждут ответа» — строк, подсказка — ячеек; «Замечаний»; иначе «Всё в порядке»', async () => {
      await openList()

      const waiting = within(row('заказ.xlsx')).getByText('Ждут ответа: 33')
      expect(waiting.getAttribute('data-tip')).toBe('Ячеек без ответа: 61')
      expect(within(row('заказ.xlsx')).getByText('Замечаний: 2')).toBeTruthy()
      expect(within(row('Ёлки.xlsx')).getByText('Всё в порядке')).toBeTruthy()
    })

    it('статус: плашка и этап словами', async () => {
      await openList()

      const status = (name: string) => {
        const cell = row(name).querySelector('td.mkl-state-col') as HTMLElement
        return [cell.querySelector('.badge')?.className, cell.querySelector('.badge')?.textContent, cell.querySelector('.mkl-sub')?.textContent]
      }
      expect(status('заказ.xlsx')).toEqual(['badge warn', 'Нужно действие', 'Этап 1 из 5: заполнение'])
      expect(status('Ёлки.xlsx')).toEqual(['badge info', 'В работе', 'Этап 2 из 5: проверка программой'])
      expect(status('обувь.xlsx')).toEqual(['badge info', 'На модерации', 'Этап 3 из 5: отправка на модерацию'])
      expect(status('старый.xls')).toEqual(['badge ok', 'Маркировки получены', 'Все 5 этапов пройдены'])
    })

    it('щелчок по строке открывает файл', async () => {
      const { user } = await openList()

      await user.click(within(row('обувь.xlsx')).getByText('ИП Сёмин'))

      expect(window.location.pathname).toBe('/marking/9')
    })

    it('щелчок по имени файла открывает файл', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('link', { name: 'заказ.xlsx' }))

      expect(window.location.pathname).toBe('/marking/12')
    })
  })

  describe('клиент', () => {
    it('не указан — серым «Клиент не указан» и «Указать клиента»; у указанного кнопки нет', async () => {
      await openList()

      const noClient = within(row('Ёлки.xlsx'))
      expect(noClient.getByText('Клиент не указан')).toBeTruthy()
      expect(noClient.getByRole('button', { name: 'Указать клиента' })).toBeTruthy()
      expect(within(row('заказ.xlsx')).queryByRole('button', { name: 'Указать клиента' })).toBeNull()
    })

    it('«Указать клиента» → окно с подсказками → «Сохранить»: имя в строке без перечитывания списка, файл не открывается', async () => {
      const { user } = await openList()

      await user.click(within(row('Ёлки.xlsx')).getByRole('button', { name: 'Указать клиента' }))

      expect(window.location.pathname).toBe('/marking')
      const dialog = within(screen.getByRole('dialog', { name: 'Указать клиента' }))
      const field = dialog.getByRole('combobox', { name: 'Клиент' }) as HTMLInputElement
      // Подсказки — уже введённые клиенты, без повторов и пустых.
      const options = [...(document.getElementById(field.getAttribute('list') ?? '')?.querySelectorAll('option') ?? [])].map((option) => (option as HTMLOptionElement).value)
      expect(options).toEqual(['ИП Сёмин', 'ТОО Ромашка'])
      // Сервер длиннее 200 символов не примет.
      expect(field.maxLength).toBe(200)
      expect((dialog.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(true)

      await user.type(field, '  ТОО Ласточка ')
      await user.click(dialog.getByRole('button', { name: 'Сохранить' }))

      expect(setClient).toHaveBeenCalledWith(11, 'ТОО Ласточка')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(row('Ёлки.xlsx')).getByText('ТОО Ласточка')).toBeTruthy()
      expect(within(row('Ёлки.xlsx')).queryByText('Клиент не указан')).toBeNull()
      expect(files).toHaveBeenCalledTimes(1)
      expect(window.location.pathname).toBe('/marking')
    })

    it('во время сохранения клиента окно не закрыть: крестик скрыт (mkl-busy), Esc не закрывает', async () => {
      setClient.mockReturnValue(new Promise(() => undefined))
      const { user } = await openList()

      await user.click(within(row('Ёлки.xlsx')).getByRole('button', { name: 'Указать клиента' }))
      const modal = screen.getByRole('dialog', { name: 'Указать клиента' })
      expect(modal.classList.contains('mkl-busy')).toBe(false)
      await user.type(within(modal).getByRole('combobox', { name: 'Клиент' }), 'ТОО Ласточка')
      await user.click(within(modal).getByRole('button', { name: 'Сохранить' }))

      expect(modal.classList.contains('mkl-busy')).toBe(true)
      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog', { name: 'Указать клиента' })).toBeTruthy()
    })

    it('ошибка сохранения клиента — в окне, окно открыто', async () => {
      setClient.mockRejectedValue(new Error('нет доступа'))
      const { user } = await openList()

      await user.click(within(row('Ёлки.xlsx')).getByRole('button', { name: 'Указать клиента' }))
      const dialog = within(screen.getByRole('dialog', { name: 'Указать клиента' }))
      await user.type(dialog.getByRole('combobox', { name: 'Клиент' }), 'ТОО Ласточка')
      await user.click(dialog.getByRole('button', { name: 'Сохранить' }))

      expect((await dialog.findByRole('alert')).textContent).toBe('нет доступа')
      expect(within(row('Ёлки.xlsx')).getByText('Клиент не указан')).toBeTruthy()
    })
  })

  describe('кнопки администратора', () => {
    it('администратору — «Правила маркировок», ведёт на страницу правил', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('button', { name: 'Правила маркировок' }))

      expect(window.location.pathname).toBe('/marking-rules')
    })

    it('маркировщику кнопки «Правила маркировок» нет', async () => {
      await openList(marker)

      expect(screen.queryByRole('button', { name: 'Правила маркировок' })).toBeNull()
    })
  })

  describe('вкладки и поиск', () => {
    it('счётчики вкладок и фильтр по вкладке; «В работе» — только во «Все»', async () => {
      const { user } = await openList()

      expect(tabs()).toEqual(['Все4', 'Нужно действие1', 'На модерации1', 'Маркировки получены1'])
      expect(screen.getByRole('radio', { name: /^Нужно действие/ }).querySelector('.count')?.className).toBe('count error')

      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx'])

      await user.click(screen.getByRole('radio', { name: /^На модерации/ }))
      expect(bodyRows()).toEqual(['обувь.xlsx'])
      // № — по текущему списку.
      expect(numbers()).toEqual(['1'])

      await user.click(screen.getByRole('radio', { name: /^Маркировки получены/ }))
      expect(bodyRows()).toEqual(['старый.xls'])

      await user.click(screen.getByRole('radio', { name: /^Все/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'Ёлки.xlsx', 'обувь.xlsx', 'старый.xls'])
    })

    it('поиск по клиенту и по имени без учёта регистра и ё/е; ничего не нашлось — сообщение', async () => {
      const { user } = await openList()
      const search = screen.getByRole('searchbox', { name: 'Поиск заказов' })
      expect(search.getAttribute('placeholder')).toBe('Клиент или имя файла')

      await user.type(search, 'ромашка')
      expect(bodyRows()).toEqual(['заказ.xlsx', 'старый.xls'])
      expect(numbers()).toEqual(['1', '2'])

      await user.clear(search)
      await user.type(search, 'семин')
      expect(bodyRows()).toEqual(['обувь.xlsx'])

      await user.clear(search)
      await user.type(search, 'ЕЛКИ')
      expect(bodyRows()).toEqual(['Ёлки.xlsx'])
      // Счётчики вкладок — по всему списку, поиск их не меняет.
      expect(tabs()[0]).toBe('Все4')

      await user.clear(search)
      await user.type(search, 'сапоги')
      expect(bodyRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
      expect(screen.getByText(/^Показано/).textContent).toBe('Показано 0 из 0')
    })
  })

  describe('страницы', () => {
    it('по 25 строк: «Показано X из Y», № сквозной, «‹ 1 2 ›», текущая выделена', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(admin, 'Заказ 30.xlsx')

      expect(bodyRows()).toHaveLength(25)
      expect(numbers()[24]).toBe('25')
      expect(screen.getByText(/^Показано/).textContent).toBe('Показано 25 из 30')
      expect(screen.getByRole('button', { name: '1' }).getAttribute('aria-current')).toBe('page')
      expect((screen.getByRole('button', { name: 'Предыдущая страница' }) as HTMLButtonElement).disabled).toBe(true)

      await user.click(screen.getByRole('button', { name: 'Следующая страница' }))

      expect(bodyRows()).toEqual(['Заказ 5.xlsx', 'Заказ 4.xlsx', 'Заказ 3.xlsx', 'Заказ 2.xlsx', 'Заказ 1.xlsx'])
      expect(numbers()).toEqual(['26', '27', '28', '29', '30'])
      expect(screen.getByText(/^Показано/).textContent).toBe('Показано 5 из 30')
      expect(screen.getByRole('button', { name: '2' }).getAttribute('aria-current')).toBe('page')
      expect(screen.getByRole('button', { name: '1' }).getAttribute('aria-current')).toBeNull()
      expect((screen.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(true)

      await user.click(screen.getByRole('button', { name: 'Предыдущая страница' }))
      expect(numbers()[0]).toBe('1')
    })

    it('смена вкладки или поиска — на первую страницу', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(admin, 'Заказ 30.xlsx')

      await user.click(screen.getByRole('button', { name: '2' }))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'заказ')
      expect(numbers()[0]).toBe('1')

      await user.click(screen.getByRole('button', { name: '2' }))
      await user.click(screen.getByRole('radio', { name: /^Все/ }))
      expect(numbers()[0]).toBe('1')
    })

    it('одна страница — переключатель «‹ 1 ›» виден, стрелки неактивны', async () => {
      await openList()

      const pager = within(screen.getByRole('navigation', { name: 'Страницы' }))
      expect(pager.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent))
        .toEqual(['Предыдущая страница', '1', 'Следующая страница'])
      expect(pager.getByRole('button', { name: '1' }).getAttribute('aria-current')).toBe('page')
      expect((pager.getByRole('button', { name: 'Предыдущая страница' }) as HTMLButtonElement).disabled).toBe(true)
      expect((pager.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.getByText(/^Показано/).textContent).toBe('Показано 4 из 4')
    })

    it('удалён единственный заказ последней страницы — показывается предыдущая, а не пустая', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      files.mockResolvedValue(many(26))
      const user = userEvent.setup()
      render(<MarkingListPage user={admin} onLogout={() => undefined} />)
      await screen.findByRole('link', { name: 'Заказ 26.xlsx' })
      await user.click(screen.getByRole('button', { name: '2' }))
      files.mockResolvedValue(many(26).slice(0, 25))

      await user.click(within(row('Заказ 1.xlsx')).getByRole('button', { name: 'Удалить заказ' }))

      expect(bodyRows()).toHaveLength(25)
      expect(numbers()[0]).toBe('1')
    })
  })

  describe('создание заказа', () => {
    async function openCreate() {
      const opened = await openList()
      await opened.user.click(screen.getByRole('button', { name: 'Создать заказ на маркировку' }))
      const dialog = within(screen.getByRole('dialog', { name: 'Создать заказ на маркировку' }))
      return { ...opened, dialog, file: dialog.getByLabelText('Excel поставщика') as HTMLInputElement }
    }

    it('«Создать заказ» недоступна, пока нет клиента и файла; подсказки клиентов; Excel и .xls', async () => {
      const { user, dialog, file } = await openCreate()
      const submit = dialog.getByRole('button', { name: 'Создать заказ' }) as HTMLButtonElement
      const client = dialog.getByRole('combobox', { name: 'Клиент' })

      expect(file.accept).toBe('.xlsx,.xls')
      expect(client.getAttribute('list')).toBeTruthy()
      expect((client as HTMLInputElement).maxLength).toBe(200)
      expect(document.getElementById(client.getAttribute('list') ?? '')?.querySelectorAll('option')).toHaveLength(2)
      expect(submit.disabled).toBe(true)
      await user.type(client, 'ТОО Ромашка')
      expect(submit.disabled).toBe(true)
      await user.upload(file, excel())
      expect(dialog.getByText('новый.xlsx')).toBeTruthy()
      expect(submit.disabled).toBe(false)
      await user.clear(client)
      expect(submit.disabled).toBe(true)
    })

    it('не Excel — сообщение в окне, на сервер не уходит', async () => {
      const { dialog, file } = await openCreate()

      fireEvent.change(file, { target: { files: [new File(['x'], 'фото.png')] } })

      expect(dialog.getByRole('alert').textContent).toBe('Нужен файл Excel .xlsx или .xls')
      expect(dialog.queryByText('фото.png')).toBeNull()
      expect(createFile).not.toHaveBeenCalled()
    })

    it('«Отмена» закрывает окно', async () => {
      const { user, dialog } = await openCreate()

      await user.click(dialog.getByRole('button', { name: 'Отмена' }))

      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('разбор: окно открыто и не закрывается, «Разбираем файл…» и строка про две минуты; после — страница файла', async () => {
      const { user, dialog, file } = await openCreate()
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const upload = excel()
      await user.type(dialog.getByRole('combobox', { name: 'Клиент' }), ' ТОО Ромашка ')
      await user.upload(file, upload)

      await user.click(dialog.getByRole('button', { name: 'Создать заказ' }))

      expect(createFile).toHaveBeenCalledWith(upload, 'ТОО Ромашка')
      expect((dialog.getByRole('button', { name: 'Разбираем файл…' }) as HTMLButtonElement).disabled).toBe(true)
      expect((dialog.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement).disabled).toBe(true)
      expect(dialog.getByRole('status').textContent)
        .toBe('Разбираем файл «новый.xlsx»: словарь и ИИ подбирают значения — это может занять до двух минут')
      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog', { name: 'Создать заказ на маркировку' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await act(async () => finish({ id: 15 } as MarkingFile))

      expect(window.location.pathname).toBe('/marking/15')
    })

    it('ошибка сервера — в окне; клиент и файл сохранены, можно повторить', async () => {
      const { user, dialog, file } = await openCreate()
      createFile.mockRejectedValue(new Error('В файле нет строк с товарами'))
      await user.type(dialog.getByRole('combobox', { name: 'Клиент' }), 'ТОО Ромашка')
      await user.upload(file, excel())

      await user.click(dialog.getByRole('button', { name: 'Создать заказ' }))

      expect((await dialog.findByRole('alert')).textContent).toBe('В файле нет строк с товарами')
      expect((dialog.getByRole('combobox', { name: 'Клиент' }) as HTMLInputElement).value).toBe('ТОО Ромашка')
      expect(dialog.getByText('новый.xlsx')).toBeTruthy()
      expect((dialog.getByRole('button', { name: 'Создать заказ' }) as HTMLButtonElement).disabled).toBe(false)
      expect(window.location.pathname).toBe('/marking')
    })
  })

  describe('удаление', () => {
    it('корзина → окно «Удалить заказ?» с пояснением → «Удалить заказ»: удалено, список перечитан; файл не открывается', async () => {
      const { user } = await openList()
      files.mockResolvedValue(list().filter((item) => item.id !== 12))

      await user.click(within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' }))

      const dialog = within(screen.getByRole('dialog', { name: 'Удалить заказ?' }))
      expect(dialog.getByText('Удалятся таблица с ответами, замечания проверки и исходный Excel — вернуть их будет нельзя. На m-ark.asia черновики и заявки останутся.')).toBeTruthy()
      expect(deleteFile).not.toHaveBeenCalled()
      const confirm = dialog.getByRole('button', { name: 'Удалить заказ' })
      expect(confirm.className).toBe('danger')

      await user.click(confirm)

      expect(deleteFile).toHaveBeenCalledWith(12)
      expect(files).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('link', { name: 'заказ.xlsx' })).toBeNull()
      expect(tabs()[0]).toBe('Все3')
      expect(window.location.pathname).toBe('/marking')
    })

    it('«Отмена» в подтверждении — ничего не удалено', async () => {
      const { user } = await openList()

      await user.click(within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Удалить заказ?' })).getByRole('button', { name: 'Отмена' }))

      expect(deleteFile).not.toHaveBeenCalled()
      expect(files).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')
    })

    it('во время удаления — спиннер на кнопке, остальные корзины недоступны', async () => {
      deleteFile.mockReturnValue(new Promise(() => undefined))
      const { user } = await openList()

      await user.click(within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Удалить заказ?' })).getByRole('button', { name: 'Удалить заказ' }))

      const button = within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' })
      expect(button.getAttribute('aria-busy')).toBe('true')
      expect(button.querySelector('.spinner')).toBeTruthy()
      expect((within(row('Ёлки.xlsx')).getByRole('button', { name: 'Удалить заказ' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('ошибка удаления — тост, строка на месте', async () => {
      deleteFile.mockRejectedValue(new Error('нет доступа'))
      const { user } = await openList()

      await user.click(within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Удалить заказ?' })).getByRole('button', { name: 'Удалить заказ' }))

      expect(await screen.findByText('нет доступа')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })
  })
})
