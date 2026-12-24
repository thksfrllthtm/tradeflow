// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { User } from '@/shared/types/user'
import { importerShipmentsApi } from './importerShipmentsApi'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { MarkingListPage } from './MarkingListPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn(), createFile: vi.fn(), clients: vi.fn(), deleteFile: vi.fn(), takeFile: vi.fn(), releaseFile: vi.fn(), assignFile: vi.fn() } }))
vi.mock('@/features/employees/employeesApi', () => ({ employeesApi: { list: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { importers: vi.fn() } }))
// Список логиста — свои тесты (CargoOrders.test.tsx).
vi.mock('./CargoOrders', () => ({ CargoOrders: () => <p>Заказы логиста</p> }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const importer: User = { ...admin, role: 'importer' }

const files = vi.mocked(markingApi.files)
const createFile = vi.mocked(markingApi.createFile)
const clients = vi.mocked(markingApi.clients)
const importers = vi.mocked(importerShipmentsApi.importers)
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
// updatedAt по умолчанию пустой (как от старого сервера) — под названием время создания.
const summary = (extra: Partial<MarkingFileSummary> & { id: number; name: string }): MarkingFileSummary => ({
  sheet: '', rows: 1, ready: 1, waiting: Math.max(0, (extra.rows ?? 1) - (extra.ready ?? 1)), ask: 0, checked: false, remarks: 0, checkedRows: 0, sent: 0, processing: 0, received: 0,
  rejected: 0, hasSource: true, createdBy: 7, returnedAt: null, createdByName: 'Создатель', clientId: 3, clientName: 'Alina', createdAt: local(2026, 10, 28, 10, 0), updatedAt: '', aiSkipped: false,
  shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, importerId: null, importerName: '', free: false, marksOpened: false, clientWaiting: 0, clientNoLogin: false, ...extra,
})

// Новые сверху: нужно действие; в работе; на модерации; маркировки получены (прошлый год, клиента нет).
const list = (): MarkingFileSummary[] => [
  summary({ id: 12, name: 'заказ.xlsx', sheet: 'Лист_1', rows: 443, ready: 410, ask: 61, checked: true, remarks: 2 }),
  summary({ id: 11, name: 'Ёлки.xlsx', rows: 316, ready: 316, clientName: 'Борис', createdAt: local(2026, 10, 27, 18, 30) }),
  summary({ id: 9, name: 'обувь.xlsx', clientName: 'ИП Сёмин', rows: 316, ready: 316, checkedRows: 316, sent: 6, createdAt: local(2026, 10, 1, 9, 5) }),
  summary({ id: 3, name: 'старый.xls', rows: 5, ready: 5, checkedRows: 5, sent: 5, received: 5, applied: 2, clientId: null, clientName: '',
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
  clients.mockResolvedValue([{ id: 5, name: 'ИП Сёмин' }, { id: 6, name: 'ТОО Ромашка' }])
  importers.mockResolvedValue([{ id: 8, name: 'ТОО Импорт' }, { id: 9, name: 'Ли Импорт' }])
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
// Восемь ячеек этапов: «число процент» каждой и подсказки полосок.
const stageCells = (name: string) => [...row(name).querySelectorAll('td.mkl-stage-col')].map((td) => `${td.querySelector('.mkl-stage-done')?.textContent} ${td.querySelector('.mkl-stage-pct')?.textContent}`)
const stageTips = (name: string) => within(row(name)).getAllByRole('progressbar').map((bar) => bar.getAttribute('data-tip'))
const fileInput = () => document.querySelector('input[type=file]') as HTMLInputElement
const excel = () => new File(['x'], 'новый.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
// Окно «Клиент заказа» (всем, кроме клиента): выбрать клиента и «Создать заказ».
const clientDialog = () => screen.findByRole('dialog', { name: 'Клиент заказа' })
const createButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Создать заказ' }) as HTMLButtonElement
async function chooseClient(user: ReturnType<typeof userEvent.setup>, name = 'ИП Сёмин') {
  const dialog = await clientDialog()
  await user.selectOptions(await within(dialog).findByLabelText('Клиент'), name)
  await user.click(createButton(dialog))
}

describe('MarkingListPage', () => {
  describe('загрузка списка', () => {
    it('пока список грузится — «Загружаем…»', () => {
      files.mockReturnValue(new Promise(() => undefined))

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(screen.getByText('Загружаем…')).toBeTruthy()
    })

    it('ошибка загрузки — текст ошибки и «Повторить», без карточки «Заказы» и «Заказов пока нет»; повтор показывает список', async () => {
      files.mockRejectedValueOnce(new Error('сеть недоступна'))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toContain('сеть недоступна')
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
      expect(screen.queryByRole('region', { name: 'Заказы' })).toBeNull()
      expect(screen.queryByText('Заказов пока нет')).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Повторить' }))

      expect(await screen.findByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(screen.getByRole('region', { name: 'Заказы' })).toBeTruthy()
      expect(files).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('пусто — та же таблица со вкладками, поиском и кнопкой, без строк; файл из кнопки уходит на разбор с клиентом', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(await screen.findByText('Заказов пока нет')).toBeTruthy()
      expect(screen.getByRole('table')).toBeTruthy()
      expect(screen.getByRole('radiogroup', { name: 'Заказы' })).toBeTruthy()
      expect(screen.getByLabelText('Поиск заказов')).toBeTruthy()
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
      expect(screen.getByRole('button', { name: 'Создать заказ на маркировку' })).toBeTruthy()
      const upload = excel()
      await user.upload(fileInput(), upload)
      await chooseClient(user)

      expect(createFile).toHaveBeenCalledWith(upload, { clientId: 5 })
    })

    it('пусто: не Excel — Alert, на сервер не уходит', async () => {
      files.mockResolvedValue([])
      render(<MarkingListPage user={admin} onLogout={() => undefined} />)
      await screen.findByText('Заказов пока нет')

      fireEvent.change(fileInput(), { target: { files: [new File(['x'], 'фото.png')] } })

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
    it('столбцы: №, Клиент, Импортёр, Файл, десять этапов, Внимание, Статус, удаление; легенды в подвале нет', async () => {
      await openList()

      const heads = screen.getAllByRole('columnheader')
      expect(heads.map((head) => head.textContent?.replace(/\u00AD/g, ''))).toEqual(['№', 'Клиент', 'Импортёр', 'Файл', 'Создано заявок', 'Модерировано', 'Коды создаются',
        'Коды получены', 'Коды нанесены', 'Отправлено логистике', 'Принято логистикой', 'У импортёра', 'Введено в оборот', 'У клиента', 'Внимание', 'Статус', ''])
      expect(heads[16].getAttribute('aria-label')).toBe('Удаление')
      expect(document.querySelector('.mkl-legend')).toBeNull()
    })

    it('№ по порядку, клиент — клиент заказа, не создатель (нет — серым «—»), файл со строкой «лист · строки · дата»', async () => {
      await openList()

      expect(numbers()).toEqual(['1', '2', '3', '4'])
      const client = (name: string) => row(name).querySelector('td.mkl-client-col') as HTMLElement
      expect(client('заказ.xlsx').textContent).toBe('Alina')
      expect(client('Ёлки.xlsx').textContent).toBe('Борис')
      expect(client('старый.xls').querySelector('.dir-none')?.textContent).toBe('—')
      expect(screen.queryByText('Создатель')).toBeNull()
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

    it('этапы: в каждой ячейке число строк, полоска и процент; подсказка — подробности этапа без вопросов и замечаний', async () => {
      await openList()

      expect(stageCells('заказ.xlsx')).toEqual(['410 93%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%'])
      expect(stageTips('заказ.xlsx')[0]).toBe('Создано заявок: 410 из 443 строк · ваш ход')
      // «Коды нанесены» — applied.
      expect(stageCells('старый.xls')).toEqual(['5 100%', '5 100%', '5 100%', '5 100%', '2 40%', '0 0%', '0 0%', '0 0%', '0 0%', '0 0%'])
      // Полоски — с подробной подписью этапа (stageDetails); подсказка при наведении — тот же текст.
      const bars = within(row('Ёлки.xlsx')).getAllByRole('progressbar')
      expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual([
        'Создано заявок: 316 из 316 строк', 'Модерировано: 0 из 316 строк', 'Коды создаются: 0 из 316 строк', 'Коды получены: 0 из 316 строк', 'Коды нанесены: 0 из 316 строк',
        'Отправлено логистике: 0 из 316 строк', 'Принято логистикой: 0 из 316 строк', 'У импортёра: 0 из 316 строк', 'Введено в оборот: 0 из 316 строк', 'У клиента: 0 из 316 строк',
      ])
      expect(stageTips('Ёлки.xlsx')).toEqual(bars.map((bar) => bar.getAttribute('aria-label')))
      expect(bars.map((bar) => bar.className)).toEqual(Array(10).fill('progress ok'))
    })

    it('процент: 100% — только пройденный целиком этап, начатый — не меньше 1%', async () => {
      files.mockResolvedValue([summary({ id: 50, name: 'почти.xlsx', rows: 316, ready: 315, sent: 316, processing: 1, received: 315 })])
      await openList(admin, 'почти.xlsx')

      expect(stageCells('почти.xlsx').slice(0, 4)).toEqual(['315 99%', '316 100%', '316 100%', '315 99%'])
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
      // Не отправленные на модерацию — серая «Черновик» (класс без тона), даже с вопросами.
      expect(status('заказ.xlsx')).toEqual(['badge', 'Черновик', 'Черновик'])
      expect(status('Ёлки.xlsx')).toEqual(['badge', 'Черновик', 'Черновик'])
      expect(status('обувь.xlsx')).toEqual(['badge info', 'На модерации', 'На модерации'])
      expect(status('старый.xls')).toEqual(['badge ok', 'Маркировки получены', 'Маркировки получены'])
    })

    it('заказ сотрудника у его клиента, маркировки снова закрыты, — не черновик: плашка по статусу, время создания; свой — черновик', async () => {
      files.mockResolvedValue([
        summary({ id: 1, name: 'свой.xlsx', createdBy: 9, updatedAt: local(2026, 10, 28, 14, 32) }),
        summary({ id: 2, name: 'сотрудника.xlsx', createdBy: 8, ready: 1, waiting: 0, processing: 1, updatedAt: local(2026, 10, 28, 14, 32) }),
      ])
      await openList({ ...admin, id: 9, role: 'client' }, 'свой.xlsx')

      const texts = (name: string) => ['td.mkl-state-col', '.mkl-sub'].map((part) => row(name).querySelector(part)?.textContent)
      expect(texts('свой.xlsx')).toEqual(['Черновик', '1 строка · сохранено 28.11, 14:32'])
      expect(texts('сотрудника.xlsx')).toEqual(['В работе', '1 строка · 28.11, 10:00'])
    })

    it('черновик: под названием «сохранено» и время последнего сохранения; у отправленного и возвращённого — время создания', async () => {
      files.mockResolvedValue([
        summary({ id: 1, name: 'черновик.xlsx', updatedAt: local(2026, 10, 28, 14, 32) }),
        summary({ id: 2, name: 'отправлен.xlsx', checkedRows: 1, sent: 1, updatedAt: local(2026, 10, 28, 14, 32) }),
        summary({ id: 3, name: 'возвращён.xlsx', returnedAt: local(2026, 10, 28, 12, 0), updatedAt: local(2026, 10, 28, 14, 32) }),
        summary({ id: 4, name: 'получен.xlsx', received: 1, updatedAt: local(2026, 10, 28, 14, 32) }),
      ])
      await openList(admin, 'черновик.xlsx')

      const sub = (name: string) => row(name).querySelector('td.mkl-file-col .mkl-sub')?.textContent
      expect(sub('черновик.xlsx')).toBe('1 строка · сохранено 28.11, 14:32')
      expect(sub('отправлен.xlsx')).toBe('1 строка · 28.11, 10:00')
      expect(sub('возвращён.xlsx')).toBe('1 строка · 28.11, 10:00')
      // Не отправлен, но маркировки получены (заказ сотрудника) — не черновик.
      expect(sub('получен.xlsx')).toBe('1 строка · 28.11, 10:00')
      expect(row('получен.xlsx').querySelector('td.mkl-state-col')?.textContent).toBe('Маркировки получены')
    })

    it('возвращённый на доработку: плашка «Возвращён на доработку», заказ во вкладке и сводке «Нужно действие»', async () => {
      files.mockResolvedValue([...list().slice(0, 2), summary({ id: 20, name: 'возвращён.xlsx', rows: 5, ready: 5, checkedRows: 5, returnedAt: local(2026, 10, 28, 12, 0) })])
      const { user } = await openList()

      const badge = row('возвращён.xlsx').querySelector('td.mkl-state-col .badge') as HTMLElement
      expect([badge.className, badge.textContent]).toEqual(['badge warn', 'Возвращён на доработку'])
      expect(stageTips('возвращён.xlsx')[1]).toBe('Модерировано: 0 из 5 строк · возвращён на доработку')
      expect(tabs()[1]).toBe('Нужно действие2')
      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'возвращён.xlsx'])
    })

    it('отправленный заказ с вопросами глазами импортера: вопросы — в «Внимании», не в подсказках этапов', async () => {
      files.mockResolvedValue([summary({ id: 30, name: 'клиент.xlsx', rows: 5, ready: 0, checkedRows: 5, sent: 5, waiting: 5, ask: 25 })])
      await openList(importer, 'клиент.xlsx')

      expect(stageTips('клиент.xlsx')[0]).toContain('Создано заявок: 0 из 5 строк')
      expect(stageTips('клиент.xlsx').join(' ')).not.toContain('ждут ответа')
      expect(within(row('клиент.xlsx')).getByText('Ждут ответа: 5')).toBeTruthy()
      expect(row('клиент.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
    })

    it('«Коды получены» из received, «Коды создаются» — на обработке и с кодами, плашка «Отклонено: N» и вкладка «Нужно действие»', async () => {
      const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
      files.mockResolvedValue([...list().slice(0, 2),
        summary({ id: 40, name: 'коды.xlsx', ...sent, received: 6, processing: 2, rejected: 2 }),
        summary({ id: 41, name: 'в обработке.xlsx', ...sent, received: 3, processing: 7 })])
      const { user } = await openList()

      expect(stageTips('коды.xlsx')[3]).toBe('Коды получены: 6 из 10 строк · отклонено: 2')
      expect(stageCells('коды.xlsx').slice(1, 4)).toEqual(['10 100%', '8 80%', '6 60%'])
      expect(stageCells('в обработке.xlsx').slice(1, 4)).toEqual(['10 100%', '10 100%', '3 30%'])
      const rejected = within(row('коды.xlsx')).getByText('Отклонено: 2')
      expect([rejected.className, rejected.getAttribute('data-tip')]).toEqual(['badge warn', 'Строк отклонено: 2'])
      expect(row('коды.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
      expect(row('в обработке.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('На модерации')
      expect(tabs()[1]).toBe('Нужно действие2')
      await user.click(screen.getByRole('radio', { name: /^Нужно действие/ }))
      expect(bodyRows()).toEqual(['заказ.xlsx', 'коды.xlsx'])
    })

    describe('жёлтые ячейки этапов — где ход зрителя', () => {
      // Автор — 9, ведёт импортёр 8. В «коды.xlsx» есть и вопросы: заказ отправлен, отвечать на них — администратору и импортёру.
      const sent = { rows: 10, ready: 10, sent: 10, received: 10, marksOpened: true, createdBy: 9, importerId: 8 }
      beforeEach(() => {
        files.mockResolvedValue([
          summary({ id: 1, name: 'коды.xlsx', ...sent, waiting: 2, applied: 6, shipped: 1 }),
          summary({ id: 2, name: 'вопросы.xlsx', rows: 10, ready: 7, createdBy: 9 }),
          summary({ id: 3, name: 'отправлено.xlsx', ...sent, applied: 10, shipped: 10 }),
        ])
      })

      // Номера этапов по каждому признаку: класс ячейки, тон полоски, подпись, подсказка.
      const mine = (name: string) => {
        const cells = [...row(name).querySelectorAll('td.mkl-stage-col')]
        const bars = within(row(name)).getAllByRole('progressbar')
        const at = (flags: (boolean | undefined)[]) => flags.flatMap((flag, index) => flag ? [index] : [])
        return [at(cells.map((cell) => cell.classList.contains('mkl-stage-mine'))), at(bars.map((bar) => bar.className === 'progress warn')),
          at(bars.map((bar) => bar.getAttribute('aria-label')?.endsWith(' · ваш ход'))), at(stageTips(name).map((tip) => tip?.endsWith(' · ваш ход')))]
      }

      it.each(['client', 'supplier'] as const)('%s: только у его этапов — класс ячейки, тон полоски warn и «ваш ход» в подписи и подсказке', async (role) => {
        await openList({ ...admin, id: 9, role }, 'коды.xlsx')

        // Вид списка заказов (широкие этапы, акцент) держится на классе таблицы.
        expect(document.querySelector('table.mkl-orders')).not.toBeNull()
        expect([...row('коды.xlsx').querySelectorAll('td.mkl-stage-mine')].map((cell) => cell.getAttribute('data-tip'))).toEqual(['Коды нанесены: 6 из 10 строк · ваш ход', 'Отправлено логистике: 1 из 10 строк · ваш ход'])
        expect(mine('коды.xlsx')).toEqual(Array(4).fill([4, 5]))
        expect(mine('вопросы.xlsx')).toEqual(Array(4).fill([0]))
        expect(mine('отправлено.xlsx')).toEqual(Array(4).fill([]))
        expect(stageTips('коды.xlsx').slice(3, 6)).toEqual(['Коды получены: 10 из 10 строк', 'Коды нанесены: 6 из 10 строк · ваш ход', 'Отправлено логистике: 1 из 10 строк · ваш ход'])
      })

      it.each([['администратор', admin], ['импортёр', { ...importer, id: 8 }]])('%s: вид тот же, жёлтый — этап 0, где вопросы ждут его', async (_, actor) => {
        await openList(actor, 'коды.xlsx')

        expect(within(row('коды.xlsx')).getByText('Ждут ответа: 2')).toBeTruthy()
        const cells = [...row('коды.xlsx').querySelectorAll('td.mkl-stage-col')]
        expect(cells.map((cell) => cell.classList.contains('mkl-stage-mine'))).toEqual(cells.map((_, index) => index === 0))
        expect(cells.map((cell) => cell.querySelector('.progress.warn') !== null)).toEqual(cells.map((_, index) => index === 0))
        expect(stageTips('коды.xlsx').map((tip) => tip?.endsWith(' · ваш ход'))).toEqual(cells.map((_, index) => index === 0))
      })

      it('импортёр держит коды, не введённые или не переданные, — жёлтых нет: его ход в «Приёмке»; этапы заказа видны', async () => {
        files.mockResolvedValue([summary({ id: 1, name: 'у импортёра.xlsx', ...sent, applied: 10, shipped: 10, accepted: 10, importer: 6, circulated: 3, handed: 1, holdsCodes: true })])
        await openList({ ...importer, id: 8 }, 'у импортёра.xlsx')

        expect(mine('у импортёра.xlsx')).toEqual(Array(4).fill([]))
        expect(stageTips('у импортёра.xlsx').slice(8, 10)).toEqual(['Введено в оборот: 3 из 10 строк', 'У клиента: 1 из 10 строк'])
      })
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

  describe('кнопка «Правила маркировок»', () => {
    it.each([['администратору', undefined], ['импортёру', importer]])('%s — есть, ведёт на страницу правил', async (_, actor) => {
      const { user } = await openList(actor)

      await user.click(screen.getByRole('button', { name: 'Правила маркировок' }))

      expect(window.location.pathname).toBe('/marking-rules')
    })

    it('модератору кнопки нет', async () => {
      await openList({ ...importer, role: 'moderator' })

      expect(screen.queryByRole('button', { name: 'Правила маркировок' })).toBeNull()
    })
  })

  describe('вкладки и поиск', () => {
    it('импортёр: заказ, где у него только коды, — в «Моих», но чужие вопросы не ждут его; взятый им и отправленный — ждут', async () => {
      const extra = { rows: 5, ready: 5, waiting: 2, sent: 5, ask: 4, remarks: 1, createdBy: 3, holdsCodes: true }
      files.mockResolvedValue([
        summary({ id: 2, name: 'ведёт сам.xlsx', ...extra, importerId: 8 }),
        summary({ id: 1, name: 'только коды.xlsx', ...extra }),
      ])
      await openList({ ...admin, id: 8, role: 'importer' }, 'только коды.xlsx')

      expect(row('только коды.xlsx').querySelector('td.mkl-attention-col')?.textContent).toBe('Всё в порядке')
      expect(row('ведёт сам.xlsx').querySelector('td.mkl-attention-col')?.textContent).toBe('Ждут ответа: 2Замечаний: 1')
      expect(tabs().slice(0, 2)).toEqual(['Все2', 'Нужно действие1'])
      expect(waiting()[0]).toBe('2 строки ждут ответа')
    })

    it('клиент: чужой заказ (создал сотрудник) — не «Нужно действие»: плашка, вкладки, «ждут ответа» и «Внимание»; свой отправленный — плашки те же, но ход не его', async () => {
      const extra = { rows: 5, ready: 3, ask: 4, remarks: 1, aiSkipped: true }
      files.mockResolvedValue([
        summary({ id: 4, name: 'свой.xlsx', createdBy: 9, ...extra, sent: 5 }),
        summary({ id: 3, name: 'вопросы.xlsx', createdBy: 8, ...extra }),
        summary({ id: 2, name: 'возврат.xlsx', createdBy: 8, rows: 5, ready: 5, returnedAt: local(2026, 10, 28, 12, 0) }),
        summary({ id: 1, name: 'получен.xlsx', createdBy: 8, ...extra, received: 4, rejected: 1 }),
      ])
      const { user } = await openList({ ...admin, id: 9, role: 'client' }, 'свой.xlsx')

      const texts = (name: string) => ['td.mkl-state-col', 'td.mkl-attention-col'].map((part) => row(name).querySelector(part)?.textContent)
      expect(texts('свой.xlsx')).toEqual(['На модерации', 'Ждут ответа: 2Замечаний: 1ИИ не проверял'])
      expect(texts('вопросы.xlsx')).toEqual(['В работе', 'Всё в порядке'])
      expect(texts('возврат.xlsx')).toEqual(['В работе', 'Всё в порядке'])
      expect(stageTips('возврат.xlsx')[1]).toBe('Модерировано: 0 из 5 строк')
      expect(texts('получен.xlsx')).toEqual(['Маркировки получены', 'Отклонено: 1'])
      expect(tabs()).toEqual(['Все4', 'Нужно действие0', 'На модерации1', 'Маркировки получены1'])
      expect(waiting()[0]).toBe('0 строк ждут ответа')

      await user.click(screen.getByRole('radio', { name: /^На модерации/ }))
      expect(bodyRows()).toEqual(['свой.xlsx'])
      await user.click(screen.getByRole('radio', { name: /^Маркировки получены/ }))
      expect(bodyRows()).toEqual(['получен.xlsx'])
    })

    describe('счётчик «Нужно действие» равен числу строк на вкладке', () => {
      const got = { rows: 5, ready: 5, sent: 5, received: 5 }
      // Автор: сотрудник 7 или клиент (поставщик) 3; ведёт импортёр 8, «оборот» — импортёр 9, а коды держит 8.
      const orders = (): MarkingFileSummary[] => [
        summary({ id: 6, name: 'вопросы.xlsx', rows: 5, ready: 3 }),
        summary({ id: 5, name: 'нанести.xlsx', createdBy: 3, importerId: 8, ...got, marksOpened: true }),
        summary({ id: 4, name: 'закрыт.xlsx', createdBy: 3, importerId: 8, ...got }),
        summary({ id: 3, name: 'без входа.xlsx', importerId: 8, ...got, marksOpened: true, clientNoLogin: true }),
        summary({ id: 2, name: 'оборот.xlsx', createdBy: 3, importerId: 9, ...got, marksOpened: true, applied: 5, shipped: 5, accepted: 5, importer: 5 }),
        summary({ id: 1, name: 'возврат.xlsx', createdBy: 3, importerId: 8, returnedAt: local(2026, 10, 28, 12, 0) }),
      ]
      it.each<[string, User['role'], number, string[]]>([
        ['клиент', 'client', 3, ['нанести.xlsx', 'возврат.xlsx']],
        ['поставщик', 'supplier', 3, ['нанести.xlsx', 'возврат.xlsx']],
        ['импортёр, ведёт и держит коды (их ход — в «Приёмке»)', 'importer', 8, ['без входа.xlsx']],
        ['импортёр, чужие заказы', 'importer', 9, []],
        ['администратор', 'admin', 7, ['вопросы.xlsx', 'без входа.xlsx']],
        ['модератор', 'moderator', 7, ['вопросы.xlsx', 'без входа.xlsx']],
      ])('%s', async (_, role, id, names) => {
        // Клиенту и поставщику сервер отдаёт только их заказы; holdsCodes — только тому, кто держит коды.
        files.mockResolvedValue(orders().filter((item) => id !== 3 || item.createdBy === 3).map((item) => ({ ...item, holdsCodes: id === 8 && item.id === 2 })))
        const { user } = await openList({ ...admin, id, role }, id === 7 ? 'вопросы.xlsx' : 'оборот.xlsx')
        if (scopeGroup()) await user.click(scope('Все'))
        expect(tabs()[1]).toBe(`Нужно действие${names.length}`)
        await user.click(within(statusTabs()).getByRole('radio', { name: /^Нужно действие/ }))
        expect([...document.querySelectorAll('tbody tr a')].map((link) => link.textContent)).toEqual(names)
      })
    })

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

    it('поиск по клиенту заказа (не создателю) и по имени файла без учёта регистра и ё/е; ничего не нашлось — сообщение', async () => {
      const { user } = await openList()
      const search = screen.getByRole('searchbox', { name: 'Поиск заказов' })
      expect(search.getAttribute('placeholder')).toBe('Клиент или имя файла')

      await user.type(search, 'ALINA')
      expect(bodyRows()).toEqual(['заказ.xlsx'])
      expect(numbers()).toEqual(['1'])

      await user.clear(search)
      await user.type(search, 'семин')
      expect(bodyRows()).toEqual(['обувь.xlsx'])

      // Создатель заказа — не клиент: по нему не ищется.
      await user.clear(search)
      await user.type(search, 'создатель')
      expect(bodyRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])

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

    it('у клиента выбран файл — заказ создаётся сразу, без окна клиента; во время загрузки кнопка недоступна и строка статуса; после — заказ сверху списка, вкладка и поиск сброшены', async () => {
      const { user } = await openList({ ...admin, id: 3, role: 'client' })
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      const upload = excel()
      await user.upload(fileInput(), upload)

      expect(screen.queryByRole('dialog')).toBeNull()
      expect(clients).not.toHaveBeenCalled()
      expect(createFile).toHaveBeenCalledTimes(1)
      expect(createFile).toHaveBeenCalledWith(upload, {})
      expect(createFile.mock.calls[0][1]?.clientId).toBeUndefined()
      // Значение поля сброшено — тот же файл можно выбрать снова.
      expect(fileInput().value).toBe('')
      expect((screen.getByRole('button', { name: 'Загружаем файл…' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.queryByRole('button', { name: 'Создать заказ на маркировку' })).toBeNull()
      expect(screen.getByRole('status').textContent)
        .toBe('Загружаем файл «новый.xlsx»: не закрывайте вкладку, пока он не загрузится')
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await user.click(within(statusTabs()).getByRole('radio', { name: /^На модерации/ }))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'обувь')
      files.mockResolvedValue([summary({ id: 15, name: 'новый.xlsx', createdBy: 3, parsing: true }), ...list()])
      await act(async () => finish({ id: 15 } as MarkingFile))

      expect(window.location.pathname).toBe('/marking')
      expect(bodyRows()[0]).toBe('новый.xlsx')
      expect(row('новый.xlsx').querySelector('.mkl-state-col')?.textContent).toBe('Обрабатывается')
      expect(row('новый.xlsx').querySelector('.mkl-attention-col')?.textContent).toBe('—')
      expect(screen.getByRole('button', { name: 'Создать заказ на маркировку' })).toBeTruthy()
    })

    it('страницу закрыли, пока файл загружался, — ответ ничего не запрашивает и никуда не переводит', async () => {
      const { user } = await openList({ ...admin, id: 3, role: 'client' })
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      await user.upload(fileInput(), excel())
      cleanup()

      await act(async () => finish({ id: 15 } as MarkingFile))

      expect(files).toHaveBeenCalledTimes(1)
      expect(window.location.pathname).toBe('/marking')
    })

    it('есть обрабатываемый заказ — список перечитывается через 4 секунды после ответа; запоздавший ответ не затирает новый, сбой убирает следующий успешный; готов — больше не перечитывается', async () => {
      vi.useRealTimers()
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const order = (parsing: boolean) => [summary({ id: 15, name: 'новый.xlsx', parsing })]
      const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(4000) })
      const state = () => row('новый.xlsx').querySelector('.mkl-state-col')?.textContent
      files.mockResolvedValue(order(true))
      render(<MarkingListPage user={{ ...admin, role: 'client' }} onLogout={() => undefined} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })

      files.mockRejectedValueOnce(new Error('сеть недоступна'))
      await tick()
      expect(screen.getByRole('alert').textContent).toContain('сеть недоступна')
      expect(state()).toBe('Обрабатывается')

      let late: (value: MarkingFileSummary[]) => void = () => undefined
      files.mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
      await tick()
      // Ответа ещё нет — следующего запроса тоже.
      await tick()
      expect(files).toHaveBeenCalledTimes(3)
      files.mockResolvedValue(order(false))
      createFile.mockResolvedValue({ id: 15 } as MarkingFile)
      await act(async () => { fireEvent.change(fileInput(), { target: { files: [excel()] } }) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(state()).toBe('Черновик')

      await act(async () => late(order(true)))
      expect(state()).toBe('Черновик')
      await tick()
      expect(files).toHaveBeenCalledTimes(4)
    })

    it('ошибка разбора — Alert под шапкой с крестиком, список виден, кнопка снова доступна', async () => {
      const { user } = await openList()
      createFile.mockRejectedValue(new Error('В файле нет строк с товарами'))

      await user.upload(fileInput(), excel())
      await chooseClient(user)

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
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(createFile).not.toHaveBeenCalled()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })
  })

  describe('клиент заказа', () => {
    for (const actor of [admin, importer] as User[]) {
      it(`${actor.role}: после файла — окно с именем файла; без клиента «Создать заказ» недоступна, с клиентом — createFile с clientId`, async () => {
        const { user } = await openList(actor)
        createFile.mockReturnValue(new Promise(() => undefined))

        const upload = excel()
        await user.upload(fileInput(), upload)

        const dialog = await clientDialog()
        expect(within(dialog).getByText('новый.xlsx')).toBeTruthy()
        expect(clients).toHaveBeenCalledTimes(1)
        const select = await within(dialog).findByLabelText('Клиент') as HTMLSelectElement
        expect([...select.options].map((option) => option.textContent)).toEqual(['Выберите', 'ИП Сёмин', 'ТОО Ромашка'])
        expect(createButton(dialog).disabled).toBe(true)
        expect(createFile).not.toHaveBeenCalled()

        await user.selectOptions(select, 'ТОО Ромашка')
        expect(createButton(dialog).disabled).toBe(false)
        await user.click(createButton(dialog))

        expect(createFile).toHaveBeenCalledTimes(1)
        expect(createFile).toHaveBeenCalledWith(upload, { clientId: 6 })
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(importers).not.toHaveBeenCalled()
        expect(screen.getByRole('status').textContent).toContain('Загружаем файл «новый.xlsx»')
      })
    }

    const supplier: User = { ...admin, id: 4, role: 'supplier' }
    const supplierDialog = () => screen.findByRole('dialog', { name: 'Клиент и импортёр' })

    it('поставщик: «Создать заказ» — только когда выбраны и клиент, и импортёр', async () => {
      const { user } = await openList(supplier)
      createFile.mockReturnValue(new Promise(() => undefined))
      const upload = excel()
      await user.upload(fileInput(), upload)

      const dialog = await supplierDialog()
      await user.selectOptions(await within(dialog).findByLabelText('Клиент'), 'ТОО Ромашка')
      expect(createButton(dialog).disabled).toBe(true)
      await user.selectOptions(within(dialog).getByLabelText('Импортёр'), 'Ли Импорт')
      await user.click(createButton(dialog))

      expect(createFile).toHaveBeenCalledWith(upload, { clientId: 6, importerId: 9 })
    })

    it('поставщик: один импортёр выбран сразу; импортёров нет — подсказка', async () => {
      importers.mockResolvedValueOnce([{ id: 8, name: 'ТОО Импорт' }]).mockResolvedValueOnce([])
      const { user } = await openList(supplier)
      await user.upload(fileInput(), excel())
      const dialog = await supplierDialog()
      expect((await within(dialog).findByLabelText('Импортёр') as HTMLSelectElement).value).toBe('8')
      await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))

      await user.upload(fileInput(), excel())
      const empty = await supplierDialog()
      expect(await within(empty).findByText('Импортёров пока нет — попросите администратора добавить импортёра')).toBeTruthy()
      expect(createButton(empty).disabled).toBe(true)
    })

    it('«Отмена» — окно закрыто, на сервер ничего не уходит', async () => {
      const { user } = await openList()

      await user.upload(fileInput(), excel())
      const dialog = await clientDialog()
      await user.selectOptions(await within(dialog).findByLabelText('Клиент'), 'ИП Сёмин')
      await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))

      expect(screen.queryByRole('dialog')).toBeNull()
      expect(createFile).not.toHaveBeenCalled()
      expect(screen.queryByRole('status')).toBeNull()
    })

    it.each([[importer, 'Клиентов пока нет — попросите администратора добавить клиента'], [admin, 'Клиентов пока нет — добавьте сотрудника с ролью «Клиент»']])('клиентов нет — подсказка по роли, выбора нет, «Создать заказ» недоступна', async (actor, text) => {
      clients.mockResolvedValue([])
      const { user } = await openList(actor)

      await user.upload(fileInput(), excel())
      const dialog = await clientDialog()

      expect(await within(dialog).findByText(text)).toBeTruthy()
      expect(within(dialog).queryByRole('combobox')).toBeNull()
      expect(createButton(dialog).disabled).toBe(true)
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

    it('есть выданные коды — они названы в подтверждении; коды у логистики — корзина недоступна, причина подсказкой', async () => {
      const done = { rows: 2, ready: 2, received: 2 }
      files.mockResolvedValue([summary({ id: 3, name: 'коды.xlsx', ...done }), summary({ id: 2, name: 'ушли.xlsx', ...done, shipped: 1 }), summary({ id: 1, name: 'ушла часть.xlsx', ...done, shippedPart: 1 })])
      const { user } = await openList(admin, 'коды.xlsx')
      const trash = (name: string) => within(row(name)).getByRole('button', { name: 'Удалить заказ' }) as HTMLButtonElement

      expect(['ушли.xlsx', 'ушла часть.xlsx'].map((name) => [trash(name).disabled, trash(name).getAttribute('data-tip')])).toEqual(Array(2).fill([true, 'Коды заказа уже у логистики']))
      await user.click(trash('коды.xlsx'))
      expect(screen.getByRole('dialog', { name: 'Удалить заказ?' }).textContent).toContain('исходный Excel и выданные коды маркировки — вернуть их будет нельзя')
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

    it('корзина: администратору — у всех; остальным — только у своих; клиенту и поставщику — только у своих неотправленных', async () => {
      const own = (id: number, name: string, createdBy: number | null, sent = 0) => summary({ id, name, createdBy, sent, rows: 5, ready: 5 })
      files.mockResolvedValue([own(3, 'заказ.xlsx', 9), own(2, 'отправлен.xlsx', 9, 5), own(1, 'чужой.xlsx', 8)])
      const trash = (name: string) => within(row(name)).queryByRole('button', { name: 'Удалить заказ' }) !== null

      await openList()
      expect([trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([true, true, true])
      cleanup()

      for (const role of ['client', 'supplier'] as const) {
        await openList({ ...admin, id: 9, role })
        expect([role, trash('заказ.xlsx'), trash('отправлен.xlsx'), trash('чужой.xlsx')]).toEqual([role, true, false, false])
        cleanup()
      }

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
      // Вопросы свободного заказа — ещё не его работа.
      expect(tabs()).toEqual(['Все1', 'Нужно действие0', 'На модерации1', 'Маркировки получены0'])

      await user.click(scope('Все'))
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx', 'свободен.xlsx', 'чужой.xlsx', 'черновик.xlsx'])
      expect(tabs()[0]).toBe('Все5')
    })

    it('вкладка и поиск — внутри выбранного списка', async () => {
      const { user } = await openList(petr, 'свой.xlsx')

      await user.click(within(statusTabs()).getByRole('radio', { name: /^На модерации/ }))
      expect(bodyRows()).toEqual(['принят.xlsx'])
      await user.click(scope('Все'))
      expect(bodyRows()).toEqual(['принят.xlsx', 'свободен.xlsx', 'чужой.xlsx'])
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
      expect(document.querySelector('tbody td')?.getAttribute('colspan')).toBe('17')
    })

    it('смена списка — на первую страницу', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(importer, 'Заказ 30.xlsx')

      await user.click(screen.getByRole('button', { name: '2' }))
      await user.click(scope('Все'))

      expect(numbers()[0]).toBe('1')
    })

    it('столбец «Импортёр» после «Клиент»: имя (своё — с «(вы)»), «Свободен» со ссылкой «Взять в работу», иначе «—»', async () => {
      const { user } = await openList(petr, 'свой.xlsx')
      await user.click(scope('Все'))

      const heads = screen.getAllByRole('columnheader').map((head) => head.firstChild?.textContent ?? '')
      expect(heads.slice(1, 4)).toEqual(['Клиент', 'Импортёр', 'Файл'])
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

  it('свободный, где всё уже получено, — «Свободен» без «Взять в работу» и не в «Свободных»', async () => {
    files.mockResolvedValue([summary({ id: 3, name: 'готов.xlsx', createdBy: 3, free: true, ...sentOrder, received: 5 }), ...team().slice(0, 1)])
    const { user } = await openList(petr, 'свой.xlsx')
    expect(scopes()).toEqual(['Мои1', 'Свободные0', 'Все2'])
    await user.click(scope('Все'))
    expect(importerCell('готов.xlsx').textContent).toBe('Свободен')
    expect(within(importerCell('готов.xlsx')).queryByRole('button')).toBeNull()
  })

  it('поставщик: столбец «Импортёр» — компания просто текстом, нет — «—»; переключателя списков нет', async () => {
    files.mockResolvedValue([summary({ id: 41, name: 'с импортёром.xlsx', createdBy: 3, importerId: 8, importerName: 'ТОО Импорт' }), summary({ id: 42, name: 'старый.xlsx', createdBy: 3 })])
    await openList({ ...admin, id: 3, role: 'supplier' }, 'старый.xlsx')
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toContain('Импортёр')
    expect(importerCell('с импортёром.xlsx').textContent).toBe('ТОО Импорт')
    expect(importerCell('старый.xlsx').textContent).toBe('—')
    expect(within(importerCell('с импортёром.xlsx')).queryByRole('combobox')).toBeNull()
    expect(scopeGroup()).toBeNull()
    expect(employees).not.toHaveBeenCalled()
  })

  it('клиент и модератор: ни переключателя, ни столбца «Импортёр» — все заказы', async () => {
    for (const actor of [{ ...admin, id: 3, role: 'client' }, { ...admin, id: 3, role: 'moderator' }] as User[]) {
      await openList(actor, 'свой.xlsx')
      expect(scopeGroup()).toBeNull()
      expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).not.toContain('Импортёр')
      expect(document.querySelector('.mkl-importer-col')).toBeNull()
      expect(bodyRows()).toHaveLength(5)
      expect(employees).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('клиент и поставщик: «Принято логистикой» — между «Отправлено логистике» и «У импортёра», по accepted, подсказка «частично» по acceptedPart', async () => {
    files.mockResolvedValue([summary({ id: 6, name: 'партия.xlsx', createdBy: 3, rows: 4, ready: 4, checkedRows: 4, sent: 4, received: 4, applied: 4,
      shipped: 4, accepted: 3, acceptedPart: 1, importer: 1, importerPart: 2 })])
    for (const actor of [{ ...admin, id: 3, role: 'client' }, { ...admin, id: 3, role: 'supplier' }] as User[]) {
      await openList(actor, 'партия.xlsx')
      const heads = screen.getAllByRole('columnheader').map((head) => head.textContent?.replace(/\u00AD/g, ''))
      const from = heads.indexOf('Коды нанесены') // у поставщика перед ним ещё «Импортёр»
      expect(heads.slice(from, from + 5)).toEqual(['Коды нанесены', 'Отправлено логистике', 'Принято логистикой', 'У импортёра', 'Введено в оборот'])
      expect(stageCells('партия.xlsx').slice(5)).toEqual(['4 100%', '3 75%', '1 25%', '0 0%', '0 0%'])
      expect(stageTips('партия.xlsx').slice(5, 8)).toEqual(['Отправлено логистике: 4 из 4 строк', 'Принято логистикой: 3 из 4 строк · частично: 1', 'У импортёра: 1 из 4 строк · частично: 2'])
      for (const old of ['Коды высланы', 'Введены в оборот', 'В обороте', 'Передано клиенту']) expect(document.querySelector('table')?.textContent).not.toContain(old)
      cleanup()
    }
  })

  it('подзаголовок «Excel поставщика → таблица для загрузки на m-ark.asia» — администратору, импортеру и модератору; клиенту и поставщику — нет', async () => {
    const subtitle = 'Excel поставщика → таблица для загрузки на m-ark.asia'
    for (const [role, shown] of [['admin', true], ['importer', true], ['moderator', true], ['client', false], ['supplier', false]] as const) {
      await openList({ ...admin, id: 8, role }, 'свой.xlsx')
      expect(screen.queryByText(subtitle) !== null, role).toBe(shown)
      cleanup()
    }
  })

  describe('администратор', () => {
    beforeEach(() => {
      employees.mockResolvedValue([employee(8, 'Пётр'), employee(9, 'Иван'), employee(10, 'Анна', 'moderator'), employee(11, 'Олег', 'importer', true)])
    })
    const pick = (name: string) => within(importerCell(name)).queryByRole('combobox') as HTMLSelectElement | null
    const optionsOf = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)

    it('пока файл обрабатывается, импортёра не сменить', async () => {
      files.mockResolvedValue([summary({ id: 15, name: 'новый.xlsx', createdBy: 4, importerId: 8, importerName: 'ТОО Импорт', parsing: true })])
      await openList(admin, 'новый.xlsx')
      await vi.waitFor(() => expect(pick('новый.xlsx')?.disabled).toBe(true))
    })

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

    it('в вариантах — компания вместо имени; нет компании — имя', async () => {
      employees.mockResolvedValue([{ ...employee(8, 'Пётр'), company: 'Восток' }, { ...employee(9, 'Иван'), company: 'Запад' }, employee(13, 'Олег')])
      await openList(admin, 'свой.xlsx')
      await screen.findAllByRole('combobox')

      expect(optionsOf(pick('свободен.xlsx') as HTMLSelectElement)).toEqual(['Свободен', 'Восток', 'Запад', 'Олег'])
      expect((pick('чужой.xlsx') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Запад')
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
      // Список перечитан, а ошибка осталась на экране.
      expect(files).toHaveBeenCalledTimes(2)
      expect(screen.getByText('Это не импортер')).toBeTruthy()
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

describe('MarkingListPage: логистика (cargo)', () => {
  it('логисту — свой список (CargoOrders): без создания, удаления и списков сотрудников, заказы этой страницы не запрашиваются', () => {
    render(<MarkingListPage user={{ ...admin, role: 'cargo' }} onLogout={() => undefined} />)

    expect(screen.getByText('Заказы логиста')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.querySelector('input[type=file]')).toBeNull()
    for (const api of [files, clients, employees]) expect(api).not.toHaveBeenCalled()
  })
})
