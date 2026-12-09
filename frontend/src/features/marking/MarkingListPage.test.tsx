// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { User } from '@/shared/types/user'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { MarkingListPage } from './MarkingListPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn(), createFile: vi.fn(), deleteFile: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const importer: User = { ...admin, role: 'importer' }

const files = vi.mocked(markingApi.files)
const createFile = vi.mocked(markingApi.createFile)
const deleteFile = vi.mocked(markingApi.deleteFile)

// «Сейчас» — 28.11.2026 15:00 по местному времени; даты файлов — тоже местные.
const NOW = new Date(2026, 10, 28, 15, 0)
const local = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const summary = (extra: Partial<MarkingFileSummary> & { id: number; name: string }): MarkingFileSummary => ({
  sheet: '', rows: 1, ready: 1, waiting: Math.max(0, (extra.rows ?? 1) - (extra.ready ?? 1)), ask: 0, checked: false, remarks: 0, checkedRows: 0, sent: 0, processing: 0, received: 0,
  hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina', createdAt: local(2026, 10, 28, 10, 0), ...extra,
})

// Новые сверху: нужно действие; в работе; на модерации; маркировки получены (прошлый год, создатель неизвестен).
const list = (): MarkingFileSummary[] => [
  summary({ id: 12, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 443, ready: 410, ask: 61, checked: true, remarks: 2 }),
  summary({ id: 11, name: 'Ёлки.xlsx', rows: 316, ready: 316, createdByName: 'Борис', createdAt: local(2026, 10, 27, 18, 30) }),
  summary({ id: 9, name: 'обувь.xlsx', createdByName: 'ИП Сёмин', rows: 316, ready: 316, checkedRows: 316, sent: 6, createdAt: local(2026, 10, 1, 9, 5) }),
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
const fileInput = () => document.querySelector('input[type=file]') as HTMLInputElement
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

    it('пусто — зона загрузки вместо таблицы, кнопки в шапке нет; файл из зоны сразу уходит на разбор без клиента', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(await screen.findByText('Перетащите Excel поставщика сюда')).toBeTruthy()
      expect(screen.queryByRole('table')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Создать заказ на маркировку' })).toBeNull()
      expect(document.querySelectorAll('input[type=file]')).toHaveLength(1)
      const upload = excel()
      await user.upload(screen.getByLabelText('Excel поставщика'), upload)

      expect(createFile).toHaveBeenCalledWith(upload)
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('пусто: во время разбора зона загрузки недоступна, строка статуса', async () => {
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

    it('пусто: не Excel в зоне — Alert, на сервер не уходит', async () => {
      files.mockResolvedValue([])
      render(<MarkingListPage user={admin} onLogout={() => undefined} />)
      await screen.findByText('Перетащите Excel поставщика сюда')

      fireEvent.change(screen.getByLabelText('Excel поставщика'), { target: { files: [new File(['x'], 'фото.png')] } })

      expect(screen.getByRole('alert').textContent).toContain('Нужен файл Excel .xlsx или .xls')
      expect(createFile).not.toHaveBeenCalled()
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
      expect(heads.map((head) => head.firstChild?.textContent ?? '')).toEqual(['№', 'Клиент', 'Файл', '1. Заполнено2. Проверено программой3. Отправлено на модерацию4. На обработке системой5. Маркировки получены', 'Внимание', 'Статус', ''])
      expect([...heads[3].querySelectorAll('li')].map((label) => label.textContent))
        .toEqual(['1. Заполнено', '2. Проверено программой', '3. Отправлено на модерацию', '4. На обработке системой', '5. Маркировки получены'])
      expect(heads[6].getAttribute('aria-label')).toBe('Удаление')
    })

    it('№ по порядку, клиент — создавший заказ аккаунт (неизвестен — серым «—»), файл со строкой «лист · строки · дата»', async () => {
      await openList()

      expect(numbers()).toEqual(['1', '2', '3', '4'])
      const client = (name: string) => row(name).querySelector('td.mkl-client-col') as HTMLElement
      expect(client('заказ.xlsx').textContent).toBe('Alina')
      expect(client('Ёлки.xlsx').textContent).toBe('Борис')
      expect(client('старый.xls').querySelector('.dir-none')?.textContent).toBe('—')
      expect(screen.queryByText('Клиент не указан')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Указать клиента' })).toBeNull()
      expect(within(row('заказ.xlsx')).getByText('лист «Лист_1» · 443 строки · 28.11, 10:00')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' }).getAttribute('href')).toBe('/marking/12')
      // Без листа; прошлый год — дата с годом.
      expect(within(row('Ёлки.xlsx')).getByText('316 строк · 27.11, 18:30')).toBeTruthy()
      expect(within(row('старый.xls')).getByText('5 строк · 30.12.2025, 11:00')).toBeTruthy()
    })

    it('имени сотрудника под файлом нет ни у администратора, ни у импортера — оно в колонке «Клиент»', async () => {
      for (const actor of [admin, importer]) {
        await openList(actor)
        const file = row('Ёлки.xlsx').querySelector('td.mkl-file-col') as HTMLElement
        expect(file.querySelector('.mkl-sub')?.textContent).toBe('316 строк · 27.11, 18:30')
        expect(file.textContent).not.toContain('Борис')
        cleanup()
      }
    })

    it('ход работы: пройденные, текущий (не начатый — с «не начато»), ещё не дошли', async () => {
      await openList()

      // Строки с вопросами и замечания проверки — этапы жёлтые с подписью.
      expect(stageStates('заказ.xlsx')).toEqual(['warn', 'warn', 'todo', 'todo', 'todo'])
      expect(stageCounts('заказ.xlsx')).toEqual(['410/443ждут ответа: 33', '0/443замечаний: 2', '0/443', '0/443', '0/443'])

      expect(stageStates('Ёлки.xlsx')).toEqual(['done', 'current', 'todo', 'todo', 'todo'])
      expect(stageCounts('Ёлки.xlsx')).toEqual(['316/316', '0/316не начато', '0/316', '0/316', '0/316'])

      expect(stageStates('обувь.xlsx')).toEqual(['done', 'done', 'current', 'todo', 'todo'])
      expect(stageCounts('обувь.xlsx')[2]).toBe('6/316')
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

    it('статус: плашка без подписи под ней', async () => {
      await openList()

      const status = (name: string) => {
        const cell = row(name).querySelector('td.mkl-state-col') as HTMLElement
        return [cell.querySelector('.badge')?.className, cell.querySelector('.badge')?.textContent, cell.textContent]
      }
      expect(status('заказ.xlsx')).toEqual(['badge warn', 'Нужно действие', 'Нужно действие'])
      expect(status('Ёлки.xlsx')).toEqual(['badge info', 'В работе', 'В работе'])
      expect(status('обувь.xlsx')).toEqual(['badge info', 'На модерации', 'На модерации'])
      expect(status('старый.xls')).toEqual(['badge ok', 'Маркировки получены', 'Маркировки получены'])
    })

    it('возвращённый на доработку: плашка «Возвращён на доработку», заказ во вкладке и сводке «Нужно действие»', async () => {
      files.mockResolvedValue([...list().slice(0, 2), summary({ id: 20, name: 'возвращён.xlsx', rows: 5, ready: 5, checkedRows: 5, returnedAt: local(2026, 10, 28, 12, 0) })])
      const { user } = await openList()

      const badge = row('возвращён.xlsx').querySelector('td.mkl-state-col .badge') as HTMLElement
      expect([badge.className, badge.textContent]).toEqual(['badge warn', 'Возвращён на доработку'])
      // Третий этап — жёлтый «возвращён», а не «не начато».
      expect(stageStates('возвращён.xlsx')).toEqual(['done', 'done', 'warn', 'todo', 'todo'])
      expect(stageCounts('возвращён.xlsx')[2]).toBe('0/5возвращён')
      expect(totals()[1]).toEqual(['2 нужно действие', 'warn'])
      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'возвращён.xlsx'])
    })

    it('отправленный заказ с вопросами глазами импортера: этапы 1–3 пройдены, четвёртый жёлтый «ждут ответа»', async () => {
      files.mockResolvedValue([summary({ id: 30, name: 'клиент.xlsx', rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, ask: 25 })])
      await openList(importer, 'клиент.xlsx')

      expect(stageStates('клиент.xlsx')).toEqual(['done', 'done', 'done', 'warn', 'todo'])
      // Подпись вместо «не начато».
      expect(stageCounts('клиент.xlsx')[3]).toBe('0/5ждут ответа: 5')
      expect(within(row('клиент.xlsx')).getByText('Ждут ответа: 5')).toBeTruthy()
      expect(row('клиент.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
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

  describe('кнопки администратора', () => {
    it('администратору — «Правила маркировок», ведёт на страницу правил', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('button', { name: 'Правила маркировок' }))

      expect(window.location.pathname).toBe('/marking-rules')
    })

    it('импортеру кнопки «Правила маркировок» нет', async () => {
      await openList(importer)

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

    it('поиск по клиенту (создателю заказа) и по имени файла без учёта регистра и ё/е; ничего не нашлось — сообщение', async () => {
      const { user } = await openList()
      const search = screen.getByRole('searchbox', { name: 'Поиск заказов' })
      expect(search.getAttribute('placeholder')).toBe('Клиент или имя файла')

      await user.type(search, 'ALINA')
      expect(bodyRows()).toEqual(['заказ.xlsx'])
      expect(numbers()).toEqual(['1'])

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
    it('«Создать заказ на маркировку» сразу открывает окно выбора файла — без отдельного окна', async () => {
      const { user } = await openList()
      const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

      await user.click(screen.getByRole('button', { name: 'Создать заказ на маркировку' }))

      expect(click).toHaveBeenCalledTimes(1)
      expect(click.mock.contexts[0]).toBe(fileInput())
      expect(fileInput().accept).toBe('.xlsx,.xls')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })

    it('выбран файл — заказ создаётся без клиента; во время разбора кнопка недоступна и строка статуса; после — страница файла', async () => {
      const { user } = await openList()
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      const upload = excel()
      await user.upload(fileInput(), upload)

      expect(createFile).toHaveBeenCalledTimes(1)
      expect(createFile).toHaveBeenCalledWith(upload)
      // Значение поля сброшено — тот же файл можно выбрать снова.
      expect(fileInput().value).toBe('')
      expect((screen.getByRole('button', { name: 'Разбираем файл…' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.queryByRole('button', { name: 'Создать заказ на маркировку' })).toBeNull()
      expect(screen.getByRole('status').textContent)
        .toBe('Разбираем файл «новый.xlsx»: словарь и ИИ подбирают значения — это может занять до двух минут')
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await act(async () => finish({ id: 15 } as MarkingFile))

      expect(window.location.pathname).toBe('/marking/15')
    })

    it('ошибка разбора — Alert под шапкой с крестиком, список виден, кнопка снова доступна', async () => {
      const { user } = await openList()
      createFile.mockRejectedValue(new Error('В файле нет строк с товарами'))

      await user.upload(fileInput(), excel())

      expect((await screen.findByRole('alert')).textContent).toContain('В файле нет строк с товарами')
      expect((screen.getByRole('button', { name: 'Создать заказ на маркировку' }) as HTMLButtonElement).disabled).toBe(false)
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

    it('корзина: администратору — у всех; остальным — только у своих; клиенту — только у своих неотправленных', async () => {
      const own = (id: number, name: string, createdBy: number | null, sent = 0) => summary({ id, name, createdBy, sent, rows: 5, ready: 5 })
      files.mockResolvedValue([own(3, 'заказ.xlsx', 9), own(2, 'отправлен.xlsx', 9, 5), own(1, 'чужой.xlsx', 8)])
      const trash = (name: string) => within(row(name)).queryByRole('button', { name: 'Удалить заказ' }) !== null

      await openList()
      expect([trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([true, true, true])
      cleanup()

      await openList({ ...admin, id: 9, role: 'client' })
      expect([trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([true, false, false])
      cleanup()

      await openList({ ...admin, id: 9, role: 'importer' })
      expect([trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([true, true, false])
    })
  })
})
