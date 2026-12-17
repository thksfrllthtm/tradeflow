// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { User } from '@/shared/types/user'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { MarkingListPage } from './MarkingListPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn(), createFile: vi.fn(), deleteFile: vi.fn(), takeFile: vi.fn(), releaseFile: vi.fn(), assignFile: vi.fn() } }))
vi.mock('@/features/employees/employeesApi', () => ({ employeesApi: { list: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const importer: User = { ...admin, role: 'importer' }

const files = vi.mocked(markingApi.files)
const createFile = vi.mocked(markingApi.createFile)
const deleteFile = vi.mocked(markingApi.deleteFile)
const takeFile = vi.mocked(markingApi.takeFile)
const releaseFile = vi.mocked(markingApi.releaseFile)
const assignFile = vi.mocked(markingApi.assignFile)
const employees = vi.mocked(employeesApi.list)
const employee = (id: number, name: string, role: Employee['role'] = 'importer', disabled = false): Employee =>
  ({ id, name, email: `${id}@example.com`, role, disabled, createdAt: '', estimateCount: 0 })

// «Сейчас» — 28.11.2026 15:00 по местному времени; даты файлов — тоже местные.
const NOW = new Date(2026, 10, 28, 15, 0)
const local = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

// waiting по умолчанию — rows − ready (как у неотправленного заказа); задан явно — берётся он.
const summary = (extra: Partial<MarkingFileSummary> & { id: number; name: string }): MarkingFileSummary => ({
  sheet: '', rows: 1, ready: 1, waiting: Math.max(0, (extra.rows ?? 1) - (extra.ready ?? 1)), ask: 0, checked: false, remarks: 0, checkedRows: 0, sent: 0, processing: 0, received: 0,
  rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Alina', createdAt: local(2026, 10, 28, 10, 0), aiSkipped: false,
  shipped: 0, shippedPart: 0, importer: 0, importerPart: 0, handed: 0, handedPart: 0, importerId: null, importerName: '', free: false, ...extra,
})

// Новые сверху: нужно действие; в работе; на модерации; маркировки получены (прошлый год, создатель неизвестен).
const list = (): MarkingFileSummary[] => [
  summary({ id: 12, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 443, ready: 410, ask: 61, checked: true, remarks: 2 }),
  summary({ id: 11, name: 'Ёлки.xlsx', rows: 316, ready: 316, createdByName: 'Борис', createdAt: local(2026, 10, 27, 18, 30) }),
  summary({ id: 9, name: 'обувь.xlsx', createdByName: 'ИП Сёмин', rows: 316, ready: 316, checkedRows: 316, sent: 6, createdAt: local(2026, 10, 1, 9, 5) }),
  summary({ id: 3, name: 'старый.xls', rows: 5, ready: 5, checkedRows: 5, sent: 5, received: 5, createdByName: '',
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
  takeFile.mockResolvedValue(undefined)
  releaseFile.mockResolvedValue(undefined)
  assignFile.mockResolvedValue(undefined)
  employees.mockResolvedValue([])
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
// Вкладки статусов (Segmented «Заказы») и переключатель списков «Мои / Свободные / Все» (импортеру и администратору).
const statusTabs = () => screen.getByRole('radiogroup', { name: 'Заказы' })
const tabs = () => within(statusTabs()).getAllByRole('radio').map((radio) => radio.textContent)
const scopeGroup = () => screen.queryByRole('radiogroup', { name: 'Списки заказов' })
const scopes = () => within(scopeGroup() as HTMLElement).getAllByRole('radio').map((radio) => radio.textContent)
const scope = (name: string) => within(scopeGroup() as HTMLElement).getByRole('radio', { name: new RegExp(`^${name}`) })
const importerCell = (name: string) => row(name).querySelector('td.mkl-importer-col') as HTMLElement
const waiting = () => { const cell = document.querySelector('.mkl-waiting'); return [cell?.textContent, cell?.querySelector('b')?.className ?? ''] }
// Ход работы: состояние шести отрезков (последнее слово className; classList схлопнул бы «warn mkl-seg warn»), подпись этапа и заметка — [текст, класс]; заметки нет — null.
const stageStates = (name: string) => [...row(name).querySelectorAll('td.mkl-stages-col .mkl-segs > .progress.mkl-seg')].map((seg) => seg.className.split(' ').pop())
const stageCaption = (name: string) => { const caption = row(name).querySelector('td.mkl-stages-col .mkl-stage-now'); return [caption?.textContent, caption?.className] }
const stageNote = (name: string) => { const note = row(name).querySelector('td.mkl-stages-col .mkl-stage-note'); return note && [note.textContent, note.className] }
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

  describe('строк ждут ответа', () => {
    it('в шапке карточки, по всем заказам списка (сумма rows − ready); полосы цифр над таблицей нет', async () => {
      const { user } = await openList()

      expect(waiting()).toEqual(['33 строки ждут ответа', 'error'])
      expect(document.querySelector('.mkl-card-head .mkl-waiting')).not.toBeNull()
      expect(document.querySelector('.mkl-totals')).toBeNull()
      // Вкладка и поиск цифру не меняют.
      await user.click(screen.getByRole('radio', { name: /^На модерации/ }))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'обувь')
      expect(waiting()[0]).toBe('33 строки ждут ответа')
    })

    it('нечего делать — цифра без цвета ошибки', async () => {
      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx' })])
      await openList(admin, 'один.xlsx')

      expect(waiting()).toEqual(['0 строк ждут ответа', ''])
    })

    it('«строка ждёт» / «строки ждут» / «строк ждут» — по числу', async () => {
      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 2, ready: 1 })])
      await openList(admin, 'один.xlsx')
      expect(waiting()[0]).toBe('1 строка ждёт ответа')
      cleanup()

      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 5, ready: 1 })])
      await openList(admin, 'один.xlsx')
      expect(waiting()[0]).toBe('4 строки ждут ответа')
      cleanup()

      files.mockResolvedValue([summary({ id: 1, name: 'один.xlsx', rows: 11, ready: 0 })])
      await openList(admin, 'один.xlsx')
      expect(waiting()[0]).toBe('11 строк ждут ответа')
    })
  })

  describe('строки', () => {
    it('столбцы: №, Клиент, Импортер, Файл, Ход работы (без списка этапов в шапке), Внимание, Статус, удаление', async () => {
      await openList()

      const heads = screen.getAllByRole('columnheader')
      expect(heads.map((head) => head.firstChild?.textContent ?? '')).toEqual(['№', 'Клиент', 'Импортер', 'Файл', 'Ход работы', 'Внимание', 'Статус', ''])
      expect(heads[4].textContent).toBe('Ход работы')
      expect(heads[4].querySelectorAll('li')).toHaveLength(0)
      expect(heads[7].getAttribute('aria-label')).toBe('Удаление')
    })

    it('легенда в подвале: этап пройден, идёт сейчас, ещё не начат — с отрезками полосы', async () => {
      await openList()

      const items = [...document.querySelectorAll('ul.mkl-legend li')]
      expect(items.map((item) => [item.querySelector('span')?.className, item.textContent])).toEqual([
        ['progress mkl-seg done', 'этап пройден'],
        ['progress mkl-seg current', 'идёт сейчас'],
        ['progress mkl-seg', 'ещё не начат'],
      ])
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

    it('ход работы: пройденные, текущий (в т. ч. 0 из N — без «не начато»), ещё не дошли; подпись этапа и заметка', async () => {
      await openList()

      // Строки с вопросами и замечания проверки — первый этап жёлтый, подпись — он, заметка жёлтая через « · ».
      expect(stageStates('заказ.xlsx')).toEqual(['warn', 'todo', 'todo', 'todo', 'todo', 'todo'])
      expect(stageCaption('заказ.xlsx')).toEqual(['1. Заполнено · 410 из 443', 'mkl-stage-now warn'])
      expect(row('заказ.xlsx').querySelector('.mkl-stage-now .mkl-stage-title')?.textContent).toBe('1. Заполнено')
      expect(row('заказ.xlsx').querySelector('.mkl-stage-now .mkl-stage-count')?.textContent).toBe('410 из 443')
      expect(stageNote('заказ.xlsx')).toEqual(['ждут ответа: 33 · замечаний: 2', 'mkl-stage-note warn'])

      // Текущий этап 0 из 316 — подпись «0 из 316», а не «не начато»; подписей нет — заметки нет.
      expect(stageStates('Ёлки.xlsx')).toEqual(['done', 'current', 'todo', 'todo', 'todo', 'todo'])
      expect(stageCaption('Ёлки.xlsx')).toEqual(['2. На модерации · 0 из 316', 'mkl-stage-now current'])
      expect(stageNote('Ёлки.xlsx')).toBeNull()
      expect(screen.queryByText(/не начато/)).toBeNull()

      expect(stageStates('обувь.xlsx')).toEqual(['done', 'current', 'todo', 'todo', 'todo', 'todo'])
      expect(stageCaption('обувь.xlsx')).toEqual(['2. На модерации · 6 из 316', 'mkl-stage-now current'])
      // Полоски — с подробной подписью этапа (stageDetails); подсказка при наведении — тот же текст.
      const bars = within(row('обувь.xlsx')).getAllByRole('progressbar')
      expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual([
        'Заполнено: 316 из 316 строк', 'На модерации: 6 из 316 строк', 'Маркировки получены: 0 из 316 строк',
        'Отправлено карго: 0 из 316 строк', 'Получено импортёром: 0 из 316 строк', 'Передано клиенту: 0 из 316 строк',
      ])
      expect(bars.map((bar) => bar.getAttribute('data-tip'))).toEqual([
        'Заполнено: 316 из 316 строк', 'На модерации: 6 из 316 строк', 'Маркировки получены: 0 из 316 строк',
        'Отправлено карго: 0 из 316 строк', 'Получено импортёром: 0 из 316 строк', 'Передано клиенту: 0 из 316 строк',
      ])
      expect(bars.map((bar) => bar.className)).toEqual(['progress ok mkl-seg done', 'progress mkl-seg current', 'progress mkl-seg todo',
        'progress mkl-seg todo', 'progress mkl-seg todo', 'progress mkl-seg todo'])
      expect(within(row('заказ.xlsx')).getAllByRole('progressbar')[0].className).toBe('progress warn mkl-seg warn')

      // Маркировки получены (этапы 1–3 пройдены) — текущий этап 4 «Отправлено карго»; заметки нет.
      expect(stageStates('старый.xls')).toEqual(['done', 'done', 'done', 'current', 'todo', 'todo'])
      expect(stageCaption('старый.xls')).toEqual(['4. Отправлено карго · 0 из 5', 'mkl-stage-now current'])
      expect(stageNote('старый.xls')).toBeNull()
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
      // Второй этап — жёлтый: подпись — он, заметка «возвращён».
      expect(stageStates('возвращён.xlsx')).toEqual(['done', 'warn', 'todo', 'todo', 'todo', 'todo'])
      expect(stageCaption('возвращён.xlsx')).toEqual(['2. На модерации · 0 из 5', 'mkl-stage-now warn'])
      expect(stageNote('возвращён.xlsx')).toEqual(['возвращён', 'mkl-stage-note warn'])
      expect(tabs()[1]).toBe('Нужно действие2')
      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'возвращён.xlsx'])
    })

    it('отправленный заказ с вопросами глазами импортера: этапы 1–2 пройдены, третий жёлтый «ждут ответа»', async () => {
      files.mockResolvedValue([summary({ id: 30, name: 'клиент.xlsx', rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 5, ask: 25 })])
      await openList(importer, 'клиент.xlsx')

      expect(stageStates('клиент.xlsx')).toEqual(['done', 'done', 'warn', 'todo', 'todo', 'todo'])
      // Подпись — третий этап, жёлтая; заметка «ждут ответа: 5».
      expect(stageCaption('клиент.xlsx')).toEqual(['3. Маркировки получены · 0 из 5', 'mkl-stage-now warn'])
      expect(stageNote('клиент.xlsx')).toEqual(['ждут ответа: 5', 'mkl-stage-note warn'])
      expect(within(row('клиент.xlsx')).getByText('Ждут ответа: 5')).toBeTruthy()
      expect(row('клиент.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
    })

    it('этап 3 из received, подпись «на обработке: N», плашка «Отклонено: N» и вкладка «Нужно действие»', async () => {
      const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
      files.mockResolvedValue([...list().slice(0, 2),
        summary({ id: 40, name: 'коды.xlsx', ...sent, received: 6, processing: 2, rejected: 2 }),
        summary({ id: 41, name: 'в обработке.xlsx', ...sent, received: 3, processing: 7 })])
      const { user } = await openList()

      expect(within(row('коды.xlsx')).getAllByRole('progressbar')[2].getAttribute('aria-label')).toBe('Маркировки получены: 6 из 10 строк · на обработке: 2 · отклонено: 2')
      expect(stageCaption('коды.xlsx')).toEqual(['3. Маркировки получены · 6 из 10', 'mkl-stage-now current'])
      expect(stageNote('коды.xlsx')).toEqual(['на обработке: 2', 'mkl-stage-note'])
      // «на обработке» этап не красит — он текущий, а не жёлтый; заметка серая.
      expect(stageStates('в обработке.xlsx')).toEqual(['done', 'done', 'current', 'todo', 'todo', 'todo'])
      expect(stageCaption('в обработке.xlsx')).toEqual(['3. Маркировки получены · 3 из 10', 'mkl-stage-now current'])
      expect(stageNote('в обработке.xlsx')).toEqual(['на обработке: 7', 'mkl-stage-note'])
      const rejected = within(row('коды.xlsx')).getByText('Отклонено: 2')
      expect([rejected.className, rejected.getAttribute('data-tip')]).toEqual(['badge warn', 'Строк отклонено: 2'])
      expect(row('коды.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
      expect(row('в обработке.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('На модерации')
      expect(tabs()[1]).toBe('Нужно действие2')
      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'коды.xlsx'])
    })

    it('отправленный с вопросами и строками на обработке — заметка этапа 3 через « · », жёлтая', async () => {
      files.mockResolvedValue([summary({ id: 42, name: 'вопросы.xlsx', rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 1, processing: 3 })])
      await openList(importer, 'вопросы.xlsx')

      expect(stageCaption('вопросы.xlsx')).toEqual(['3. Маркировки получены · 0 из 5', 'mkl-stage-now warn'])
      expect(stageNote('вопросы.xlsx')).toEqual(['ждут ответа: 1 · на обработке: 3', 'mkl-stage-note warn'])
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

      await user.click(within(statusTabs()).getByRole('radio', { name: /^Все/ }))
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
      await user.click(within(statusTabs()).getByRole('radio', { name: /^Все/ }))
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

      // Чужой заказ у импортера — в списке «Все».
      const { user } = await openList({ ...admin, id: 9, role: 'importer' })
      await user.click(scope('Все'))
      expect([trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([true, true, false])
    })
  })
})

describe('MarkingListPage: закрепление заказов за импортерами', () => {
  const petr: User = { ...admin, id: 8, name: 'Пётр', role: 'importer' }
  const sentOrder = { rows: 5, ready: 5, checkedRows: 5, sent: 5, waiting: 0 }
  // Глазами импортера 8: свой заказ; заказ клиента, который он ведёт; свободный (с вопросами — «нужно действие»);
  // взятый другим импортером; заказ клиента, никем не взятый и не отправленный.
  const team = (): MarkingFileSummary[] => [
    summary({ id: 5, name: 'свой.xlsx', createdBy: 8, createdByName: 'Пётр', importerId: 8, importerName: 'Пётр' }),
    summary({ id: 4, name: 'принят.xlsx', createdBy: 3, importerId: 8, importerName: 'Пётр', ...sentOrder }),
    summary({ id: 3, name: 'свободен.xlsx', createdBy: 3, free: true, ...sentOrder, waiting: 2 }),
    summary({ id: 2, name: 'чужой.xlsx', createdBy: 3, importerId: 9, importerName: 'Иван', ...sentOrder }),
    summary({ id: 1, name: 'черновик.xlsx', createdBy: 3 }),
  ]
  beforeEach(() => { files.mockResolvedValue(team()) })

  describe('импортер', () => {
    it('по умолчанию «Мои»; переключение списков меняет строки и вкладки; «Свободные» с ненулевым счётчиком — заметным тоном', async () => {
      const { user } = await openList(petr, 'свой.xlsx')

      expect(scopes()).toEqual(['Мои2', 'Свободные1', 'Все5'])
      // Переключатель списков — в шапке страницы, слева от «Создать заказ на маркировку»; вкладки статусов — в карточке.
      expect(scopeGroup()?.closest('.dir-head-actions')).toBe(screen.getByRole('button', { name: 'Создать заказ на маркировку' }).closest('.dir-head-actions'))
      expect(scopeGroup()?.closest('.dir-head-actions')).not.toBeNull()
      expect(statusTabs().closest('.mkl-card')).not.toBeNull()
      expect(scope('Мои').getAttribute('aria-checked')).toBe('true')
      expect(scope('Свободные').querySelector('.count')?.className).toBe('count warn')
      expect(scope('Мои').querySelector('.count')?.className).toBe('count')
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx'])
      expect(tabs()).toEqual(['Все2', 'Нужно действие0', 'На модерации1', 'Маркировки получены0'])

      await user.click(scope('Свободные'))
      expect(bodyRows()).toEqual(['свободен.xlsx'])
      expect(tabs()).toEqual(['Все1', 'Нужно действие1', 'На модерации0', 'Маркировки получены0'])

      await user.click(scope('Все'))
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx', 'свободен.xlsx', 'чужой.xlsx', 'черновик.xlsx'])
      expect(tabs()[0]).toBe('Все5')
    })

    it('вкладка и поиск — внутри выбранного списка', async () => {
      const { user } = await openList(petr, 'свой.xlsx')

      await user.click(within(statusTabs()).getByRole('radio', { name: /^На модерации/ }))
      expect(bodyRows()).toEqual(['принят.xlsx'])
      await user.click(scope('Все'))
      expect(bodyRows()).toEqual(['принят.xlsx', 'чужой.xlsx'])
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'чужой')
      expect(bodyRows()).toEqual(['чужой.xlsx'])
    })

    it('пустой список «Свободные» — обычная пустая строка таблицы, а не зона загрузки', async () => {
      files.mockResolvedValue(team().filter((item) => !item.free))
      const { user } = await openList(petr, 'свой.xlsx')

      expect(scope('Свободные').querySelector('.count')?.className).toBe('count')
      await user.click(scope('Свободные'))

      expect(screen.getByRole('table')).toBeTruthy()
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
      expect(document.querySelector('tbody td')?.getAttribute('colspan')).toBe('8')
    })

    it('смена списка — на первую страницу', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(importer, 'Заказ 30.xlsx')

      await user.click(screen.getByRole('button', { name: '2' }))
      await user.click(scope('Все'))

      expect(numbers()[0]).toBe('1')
    })

    it('столбец «Импортер» после «Клиент»: имя (своё — с «(вы)»), «Свободен» со ссылкой «Взять в работу», иначе «—»', async () => {
      const { user } = await openList(petr, 'свой.xlsx')
      await user.click(scope('Все'))

      const heads = screen.getAllByRole('columnheader').map((head) => head.firstChild?.textContent ?? '')
      expect(heads.slice(1, 4)).toEqual(['Клиент', 'Импортер', 'Файл'])
      expect(importerCell('свой.xlsx').textContent).toBe('Пётр (вы)')
      expect(importerCell('свой.xlsx').querySelector('.dir-none')?.textContent).toBe(' (вы)')
      expect(importerCell('чужой.xlsx').textContent).toBe('Иван')
      expect(within(importerCell('чужой.xlsx')).queryByRole('button')).toBeNull()
      expect(importerCell('свободен.xlsx').querySelector('.status-dot')?.textContent).toBe('Свободен')
      const take = within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' })
      expect(take.className).toBe('button-link mkl-take')
      expect(importerCell('черновик.xlsx').querySelector('.dir-none')?.textContent).toBe('—')
      expect(screen.queryByRole('combobox')).toBeNull()
      expect(employees).not.toHaveBeenCalled()
    })

    it('«Взять»: takeFile, заказ не открывается, на время запроса — загрузка, после — список перечитан', async () => {
      let finish: () => void = () => undefined
      takeFile.mockReturnValue(new Promise((resolve) => { finish = () => resolve(undefined) }))
      const { user } = await openList(petr, 'свой.xlsx')
      await user.click(scope('Свободные'))
      files.mockResolvedValue(team().map((item) => item.id === 3 ? { ...item, free: false, importerId: 8, importerName: 'Пётр' } : item))

      await user.click(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }))

      expect(takeFile).toHaveBeenCalledWith(3)
      expect(window.location.pathname).toBe('/marking')
      expect(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }).getAttribute('aria-busy')).toBe('true')

      await act(async () => finish())

      expect(files).toHaveBeenCalledTimes(2)
      expect(scopes()).toEqual(['Мои3', 'Свободные0', 'Все5'])
      expect(bodyRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
      expect(window.location.pathname).toBe('/marking')
    })

    it('ошибка «Взять» — сообщение сервера в тосте, заказ свободен', async () => {
      takeFile.mockRejectedValue(new Error('Заказ уже взял другой импортер'))
      const { user } = await openList(petr, 'свой.xlsx')
      await user.click(scope('Свободные'))

      await user.click(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }))

      expect(await screen.findByText('Заказ уже взял другой импортер')).toBeTruthy()
      expect(document.getElementById('toast-region')?.textContent).toContain('Заказ уже взял другой импортер')
      expect(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' })).toBeTruthy()
    })
  })

  it('клиент и модератор: ни переключателя, ни столбца «Импортер» — все заказы', async () => {
    for (const actor of [{ ...admin, id: 3, role: 'client' }, { ...admin, id: 3, role: 'moderator' }] as User[]) {
      await openList(actor, 'свой.xlsx')
      expect(scopeGroup()).toBeNull()
      expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).not.toContain('Импортер')
      expect(document.querySelector('.mkl-importer-col')).toBeNull()
      expect(bodyRows()).toHaveLength(5)
      expect(employees).not.toHaveBeenCalled()
      cleanup()
    }
  })

  describe('администратор', () => {
    beforeEach(() => {
      employees.mockResolvedValue([employee(8, 'Пётр'), employee(9, 'Иван'), employee(10, 'Анна', 'moderator'), employee(11, 'Олег', 'importer', true)])
    })
    const pick = (name: string) => within(importerCell(name)).queryByRole('combobox') as HTMLSelectElement | null
    const optionsOf = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)

    it('по умолчанию «Все»; выбор импортера — у свободных и принятых заказов, у своего заказа импортера и черновика — текст', async () => {
      await openList(admin, 'свой.xlsx')

      expect(scope('Все').getAttribute('aria-checked')).toBe('true')
      expect(scopes()).toEqual(['Мои0', 'Свободные1', 'Все5'])
      expect(employees).toHaveBeenCalledTimes(1)
      await screen.findAllByRole('combobox')
      expect(pick('свой.xlsx')).toBeNull()
      expect(importerCell('свой.xlsx').textContent).toBe('Пётр')
      expect(pick('черновик.xlsx')).toBeNull()
      expect(importerCell('черновик.xlsx').textContent).toBe('—')
      // Варианты: «Свободен» и активные импортеры.
      expect(optionsOf(pick('свободен.xlsx') as HTMLSelectElement)).toEqual(['Свободен', 'Пётр', 'Иван'])
      expect((pick('свободен.xlsx') as HTMLSelectElement).value).toBe('')
      expect((pick('чужой.xlsx') as HTMLSelectElement).value).toBe('9')
      expect((pick('принят.xlsx') as HTMLSelectElement).value).toBe('8')
    })

    it('выбор импортера — assignFile и перечитать список; «Свободен» — releaseFile; заказ не открывается', async () => {
      const { user } = await openList(admin, 'свой.xlsx')
      await screen.findAllByRole('combobox')

      await user.selectOptions(pick('свободен.xlsx') as HTMLSelectElement, 'Иван')
      expect(assignFile).toHaveBeenCalledWith(3, 9)
      await vi.waitFor(() => expect(files).toHaveBeenCalledTimes(2))

      await user.selectOptions(pick('принят.xlsx') as HTMLSelectElement, 'Свободен')
      expect(releaseFile).toHaveBeenCalledWith(4)
      await vi.waitFor(() => expect(files).toHaveBeenCalledTimes(3))
      expect(window.location.pathname).toBe('/marking')
    })

    it('ошибка закрепления — тост, прежнее значение', async () => {
      assignFile.mockRejectedValue(new Error('Это не импортер'))
      const { user } = await openList(admin, 'свой.xlsx')
      await screen.findAllByRole('combobox')

      await user.selectOptions(pick('чужой.xlsx') as HTMLSelectElement, 'Пётр')

      expect(await screen.findByText('Это не импортер')).toBeTruthy()
      expect((pick('чужой.xlsx') as HTMLSelectElement).value).toBe('9')
      expect(files).toHaveBeenCalledTimes(1)
    })

    it('список сотрудников не пришёл — просто имя, без выбора', async () => {
      employees.mockRejectedValue(new Error('сеть'))
      await openList(admin, 'свой.xlsx')
      await vi.waitFor(() => expect(employees).toHaveBeenCalled())

      expect(screen.queryByRole('combobox')).toBeNull()
      expect(importerCell('чужой.xlsx').textContent).toBe('Иван')
      expect(importerCell('свободен.xlsx').querySelector('.status-dot')?.textContent).toBe('Свободен')
      expect(within(importerCell('свободен.xlsx')).queryByRole('button', { name: 'Взять в работу' })).toBeNull()
    })
  })
})
