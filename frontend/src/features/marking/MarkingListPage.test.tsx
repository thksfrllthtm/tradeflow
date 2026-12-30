// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { importerShipmentsApi } from './importerShipmentsApi'
import { MarkingFile, MarkingFileSummary, markingApi } from './markingApi'
import { listPath } from './markingList'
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
const moderator: User = { ...admin, role: 'moderator' }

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
  shipped: 0, shippedPart: 0, accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, importerId: null, importerName: '', free: false, marksOpened: false, clientWaiting: 0, clientNoLogin: false, direct: 0, importerWaiting: 0, toCirculate: 0, toHand: 0, importerActs: false, editAsked: 0, editOpen: 0, rowsAsked: 0, ...extra,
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
// Выбор списка («Мои заказы», «Свободные», «Все заказы») — администратору и импортёру; плашки «Ваш ход» — всем.
const scopeSelect = () => screen.queryByRole('combobox', { name: 'Список заказов' }) as HTMLSelectElement | null
const chooseScope = (user: ReturnType<typeof userEvent.setup>, name: string) => user.selectOptions(scopeSelect() as HTMLSelectElement, name)
const turnGroup = () => screen.queryByRole('group', { name: 'Ваш ход' })
const chips = () => within(turnGroup() as HTMLElement).queryAllByRole('button').map((button) => button.textContent)
const chip = (name: string) => within(turnGroup() as HTMLElement).getByRole('button', { name: new RegExp(`^${name}: \\d+$`) })
const NOTHING = 'Здесь от вас ничего не нужно'
const shownText = () => screen.getByText(/^Показано/).textContent
const importerCell = (name: string) => row(name).querySelector('td.mkl-importer-col') as HTMLElement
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
// Окно «Импортёр заказа» (клиенту: клиент заказа — он сам): выбрать импортёра и «Создать заказ».
const importerDialog = () => screen.findByRole('dialog', { name: 'Импортёр заказа' })
async function chooseImporter(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await importerDialog()
  await user.selectOptions(await within(dialog).findByLabelText('Импортёр'), 'Ли Импорт')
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

    it('пусто — та же таблица с выбором списка, поиском и кнопкой, без строк; файл из кнопки уходит на разбор с клиентом', async () => {
      files.mockResolvedValue([])
      createFile.mockReturnValue(new Promise(() => undefined))
      const user = userEvent.setup()

      render(<MarkingListPage user={admin} onLogout={() => undefined} />)

      expect(await screen.findByText('Заказов пока нет')).toBeTruthy()
      expect(screen.getByRole('table')).toBeTruthy()
      expect(scopeSelect()?.value).toBe('all')
      expect(turnGroup()?.textContent).toBe(NOTHING)
      expect(screen.getByLabelText('Поиск заказов')).toBeTruthy()
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
      expect(screen.getByRole('button', { name: 'Создать заказ' })).toBeTruthy()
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

  describe('«Ваш ход»', () => {
    const sent = { rows: 10, ready: 10, sent: 10, createdBy: 3 }
    // У администратора: нанести и отправить за клиента без входа, свой возвращённый, два заказа с вопросами, один — без шагов.
    const work = (): MarkingFileSummary[] => [
      summary({ id: 5, name: 'коды.xlsx', ...sent, received: 10, applied: 4, marksOpened: true, clientNoLogin: true }),
      summary({ id: 4, name: 'возврат.xlsx', returnedAt: local(2026, 10, 28, 12, 0) }),
      summary({ id: 3, name: 'вопросы.xlsx', rows: 10, ready: 7, remarks: 1 }),
      summary({ id: 2, name: 'ещё вопросы.xlsx', ...sent, waiting: 2 }),
      summary({ id: 1, name: 'без дела.xlsx', ...sent }),
    ]
    const all = ['коды.xlsx', 'возврат.xlsx', 'вопросы.xlsx', 'ещё вопросы.xlsx', 'без дела.xlsx']
    const pressed = () => within(turnGroup() as HTMLElement).getAllByRole('button', { pressed: true }).map((button) => button.textContent)
    const nonePressed = () => within(turnGroup() as HTMLElement).queryAllByRole('button', { pressed: true })

    it('администратор: число шага — сумма по заказам, у шага без числа — число заказов; порядок — по этапам работы', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')

      const steps = ['Ждут ответа: 5', 'Замечаний: 1', 'Исправьте и отправьте снова: 1', 'Нанесите коды: 6', 'Отправьте логистике: 4']
      expect(chips()).toEqual(steps)
      expect(turnGroup()?.closest('.mkl-card-head')).not.toBeNull()
      expect(within(turnGroup() as HTMLElement).getByText('Ваш ход')).toBeTruthy()
      expect(chip('Ждут ответа').className).toBe('chip-button warn')
      expect(screen.queryByText(NOTHING)).toBeNull()
      // Поиск числа не меняет.
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'без дела')
      expect(bodyRows()).toEqual(['без дела.xlsx'])
      expect(chips()).toEqual(steps)
    })

    it('импортёр: шаги «Приёмки» — суммой по его заказам, вопросы — первыми', async () => {
      files.mockResolvedValue([
        summary({ id: 4, name: 'передать.xlsx', ...sent, importerId: 9, holdsCodes: true, toCirculate: 1, toHand: 2 }),
        summary({ id: 3, name: 'принять.xlsx', ...sent, importerId: 7, importerWaiting: 4, toCirculate: 3 }),
        summary({ id: 2, name: 'вопросы.xlsx', ...sent, importerId: 7, waiting: 2 }),
        summary({ id: 1, name: 'чужой.xlsx', ...sent, importerId: 9, waiting: 5 }),
      ])
      const { user } = await openList(importer, 'принять.xlsx')

      expect(chips()).toEqual(['Ждут ответа: 2', 'Примите коды: 4', 'Введите в оборот: 4', 'Передайте клиенту: 2'])
      await user.click(chip('Введите в оборот'))
      expect(bodyRows()).toEqual(['передать.xlsx', 'принять.xlsx'])
    })

    // Зритель — 3: свои заказы (на вопросы отправленного отвечает только модератор) и заказ сотрудника, где он клиент.
    const owned = (): MarkingFileSummary[] => [
      summary({ id: 5, name: 'коды.xlsx', ...sent, received: 10, applied: 4, marksOpened: true }),
      summary({ id: 4, name: 'вопросы.xlsx', createdBy: 3, rows: 10, ready: 7, remarks: 1 }),
      summary({ id: 3, name: 'ещё вопросы.xlsx', createdBy: 3, rows: 5, ready: 3 }),
      summary({ id: 2, name: 'отправлен.xlsx', ...sent, waiting: 2, free: true }),
      summary({ id: 1, name: 'сотрудника.xlsx', createdBy: 8, rows: 10, ready: 8, remarks: 1, clientWaiting: 2 }),
      summary({ id: 6, name: 'черновик.xlsx', createdBy: 3, checked: true }),
    ]
    const ownSteps: [string, string[]][] = [
      ['Ждут ответа: 5', ['вопросы.xlsx', 'ещё вопросы.xlsx']], ['Замечаний: 1', ['вопросы.xlsx']], ['Отправьте на модерацию: 1', ['черновик.xlsx']], ['Нанесите коды: 6', ['коды.xlsx']], ['Отправьте логистике: 4', ['коды.xlsx']],
    ]
    it.each<[string, User['role'], [string, string[]][]]>([
      ['клиент: и «Примите коды»', 'client', [...ownSteps, ['Примите коды: 2', ['сотрудника.xlsx']]]],
      ['поставщик', 'supplier', ownSteps],
      ['модератор: коды клиента — не его ход', 'moderator', [
        ['Ждут ответа: 7', ['вопросы.xlsx', 'ещё вопросы.xlsx', 'отправлен.xlsx']], ['Замечаний: 1', ['вопросы.xlsx']], ['Отправьте на модерацию: 1', ['черновик.xlsx']],
      ]],
    ])('%s: шаги по всем его заказам, нажатие фильтрует; ни выбора списка, ни «Свободных заказов»', async (_, role, expected) => {
      files.mockResolvedValue(owned())
      const { user } = await openList({ ...admin, id: 3, role }, 'коды.xlsx')
      const everything = ['коды.xlsx', 'вопросы.xlsx', 'ещё вопросы.xlsx', 'отправлен.xlsx', 'сотрудника.xlsx', 'черновик.xlsx']

      expect(chips()).toEqual(expected.map(([label]) => label))
      expect(scopeSelect()).toBeNull()
      expect(bodyRows()).toEqual(everything)
      for (const [label, names] of expected) {
        await user.click(screen.getByRole('button', { name: label }))
        expect(pressed()).toEqual([label])
        expect(bodyRows()).toEqual(names)
        expect(shownText()).toBe(`Показано ${names.length} из ${names.length}`)
      }
      await user.click(screen.getByRole('button', { name: expected[expected.length - 1][0] }))
      expect(nonePressed()).toEqual([])
      expect(bodyRows()).toEqual(everything)
      expect(shownText()).toBe('Показано 6 из 6')
    })

    it('нажатие оставляет заказы с этим шагом, другая плашка — заменяет, повторное нажатие — снимает', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')
      expect(nonePressed()).toEqual([])
      expect(shownText()).toBe('Показано 5 из 5')

      await user.click(chip('Ждут ответа'))
      expect(bodyRows()).toEqual(['вопросы.xlsx', 'ещё вопросы.xlsx'])
      expect(numbers()).toEqual(['1', '2'])
      expect(shownText()).toBe('Показано 2 из 2')
      expect(pressed()).toEqual(['Ждут ответа: 5'])
      expect(chip('Ждут ответа').className).toBe('chip-button warn active')

      await user.click(chip('Исправьте и отправьте снова'))
      expect(bodyRows()).toEqual(['возврат.xlsx'])
      expect(pressed()).toEqual(['Исправьте и отправьте снова: 1'])

      await user.click(chip('Исправьте и отправьте снова'))
      expect(bodyRows()).toEqual(all)
      expect(shownText()).toBe('Показано 5 из 5')
      expect(nonePressed()).toEqual([])
    })

    it('шаг и поиск — вместе; шаг — внутри выбранного списка', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')

      await user.click(chip('Ждут ответа'))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'ещё')
      expect(bodyRows()).toEqual(['ещё вопросы.xlsx'])
      await user.clear(screen.getByRole('searchbox', { name: 'Поиск заказов' }))
      await chooseScope(user, 'Мои заказы')
      expect(chips()).toEqual(['Ждут ответа: 3', 'Замечаний: 1', 'Исправьте и отправьте снова: 1'])
      expect(bodyRows()).toEqual(['вопросы.xlsx'])
    })

    it('плашка — на первую страницу: выбор шага, снятие и «Свободные заказы»', async () => {
      files.mockResolvedValue(many(30).map((item) => ({ ...item, ready: 0, waiting: 1, sent: 1, createdBy: 3, free: true })))
      const { user } = await openList(admin, 'Заказ 30.xlsx')

      for (const name of ['Ждут ответа', 'Ждут ответа', 'Свободные заказы']) {
        await user.click(screen.getByRole('button', { name: '2' }))
        expect(numbers()[0]).toBe('26')
        await user.click(chip(name))
        expect(numbers()[0]).toBe('1')
      }
    })

    it('выбранного шага после перечитывания списка больше нет — фильтр снят', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')
      await user.click(chip('Исправьте и отправьте снова'))
      expect(bodyRows()).toEqual(['возврат.xlsx'])
      files.mockResolvedValue(work().filter((item) => item.id !== 4))

      await user.click(within(row('возврат.xlsx')).getByRole('button', { name: 'Удалить заказ' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Удалить заказ?' })).getByRole('button', { name: 'Удалить заказ' }))

      expect(await screen.findByRole('link', { name: 'коды.xlsx' })).toBeTruthy()
      expect(bodyRows()).toEqual(['коды.xlsx', 'вопросы.xlsx', 'ещё вопросы.xlsx', 'без дела.xlsx'])
      expect(chips()).toEqual(['Ждут ответа: 5', 'Замечаний: 1', 'Нанесите коды: 6', 'Отправьте логистике: 4'])
      expect(nonePressed()).toEqual([])
    })

    it('«Свободные заказы: N» — последней: открывает список «Свободные» и снимает выбранный шаг; в нём самом плашки нет', async () => {
      files.mockResolvedValue([...work(), summary({ id: 7, name: 'свободен.xlsx', ...sent, free: true, waiting: 1 }), summary({ id: 6, name: 'свободен без вопросов.xlsx', ...sent, free: true })])
      const { user } = await openList(admin, 'коды.xlsx')
      expect(chips().at(-1)).toBe('Свободные заказы: 2')
      await user.click(chip('Ждут ответа'))

      await user.click(chip('Свободные заказы'))

      expect(scopeSelect()?.value).toBe('free')
      expect(bodyRows()).toEqual(['свободен.xlsx', 'свободен без вопросов.xlsx'])
      expect(chips()).toEqual(['Ждут ответа: 1'])
      expect(nonePressed()).toEqual([])
    })

    it('снятый сменой списка шаг сам не возвращается: во «Всех» снова все заказы, плашка не нажата', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')
      const all = bodyRows()
      await user.click(chip('Нанесите коды'))
      expect(bodyRows().length).toBeLessThan(all.length)

      await chooseScope(user, 'Мои заказы')
      await chooseScope(user, 'Все заказы')

      expect(nonePressed()).toEqual([])
      expect(bodyRows()).toEqual(all)
    })

    it('список, плашка и поиск — в адресе: после обновления страницы те же; «Все заказы» из заказа вернёт к ним (listPath)', async () => {
      files.mockResolvedValue(work())
      const { user } = await openList(admin, 'коды.xlsx')
      expect(window.location.search).toBe('')
      expect(listPath()).toBe('/marking')

      await chooseScope(user, 'Мои заказы')
      await user.click(chip('Ждут ответа'))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'вопросы')
      expect(bodyRows()).toEqual(['вопросы.xlsx'])
      const address = window.location.pathname + window.location.search
      expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ scope: 'mine', step: 'Ждут ответа', q: 'вопросы' })
      expect(listPath()).toBe(address)
      cleanup()

      // Обновление страницы: тот же адрес, страница собирается заново. Шаг из адреса не снимается, пока список не пришёл.
      await openList(admin, 'вопросы.xlsx')
      expect(scopeSelect()?.value).toBe('mine')
      expect(pressed()).toEqual(['Ждут ответа: 3'])
      expect((screen.getByRole('searchbox', { name: 'Поиск заказов' }) as HTMLInputElement).value).toBe('вопросы')
      expect(bodyRows()).toEqual(['вопросы.xlsx'])
      expect(window.location.pathname + window.location.search).toBe(address)
    })

    it('шага из адреса в списке нет — фильтр снят и из адреса убран; чужое значение ?scope= — список по умолчанию', async () => {
      files.mockResolvedValue(work())
      window.history.replaceState(null, '', `/marking?scope=чужой&step=${encodeURIComponent('Такого шага нет')}`)
      await openList(admin, 'коды.xlsx')

      expect(scopeSelect()?.value).toBe('all')
      expect(bodyRows()).toEqual(all)
      expect(nonePressed()).toEqual([])
      await vi.waitFor(() => expect(new URLSearchParams(window.location.search).has('step')).toBe(false))
    })

    it('ни шагов, ни свободных — «Здесь от вас ничего не нужно» без заголовка и плашек', async () => {
      files.mockResolvedValue([summary({ id: 1, name: 'без дела.xlsx', sent: 1 })])
      for (const role of ['admin', 'importer', 'moderator', 'client', 'supplier'] as const) {
        await openList({ ...admin, role }, 'без дела.xlsx')
        expect(turnGroup()?.textContent).toBe(NOTHING)
        expect(turnGroup()?.querySelector('.mkl-turn-none')).not.toBeNull()
        expect(chips()).toEqual([])
        cleanup()
      }
    })

    it.each<[User['role'], boolean]>([['admin', true], ['importer', true], ['moderator', false], ['client', false], ['supplier', false]])('%s: «Ваш ход» и «Создать заказ», выбор списка — только администратору и импортёру; вкладок и подзаголовка нет', async (role, select) => {
      await openList({ ...admin, role })

      expect([turnGroup() !== null, scopeSelect() !== null]).toEqual([true, select])
      expect(screen.getByRole('button', { name: 'Создать заказ' })).toBeTruthy()
      expect(screen.queryByRole('radiogroup')).toBeNull()
      expect(screen.queryByText(/m-ark\.asia/)).toBeNull()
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

    it('возвращённый на доработку: плашка «Возвращён на доработку», плашка «Ваш ход» его находит', async () => {
      files.mockResolvedValue([...list().slice(0, 2), summary({ id: 20, name: 'возвращён.xlsx', rows: 5, ready: 5, checkedRows: 5, returnedAt: local(2026, 10, 28, 12, 0) })])
      const { user } = await openList(moderator)

      const badge = row('возвращён.xlsx').querySelector('td.mkl-state-col .badge') as HTMLElement
      expect([badge.className, badge.textContent]).toEqual(['badge warn', 'Возвращён на доработку'])
      expect(stageTips('возвращён.xlsx')[1]).toBe('Модерировано: 0 из 5 строк · возвращён на доработку')
      await user.click(chip('Исправьте и отправьте снова'))
      expect(bodyRows()).toEqual(['возвращён.xlsx'])
    })

    it('отправленный заказ с вопросами глазами импортера: вопросы — в «Внимании», не в подсказках этапов', async () => {
      files.mockResolvedValue([summary({ id: 30, name: 'клиент.xlsx', rows: 5, ready: 0, checkedRows: 5, sent: 5, waiting: 5, ask: 25 })])
      await openList(importer, 'клиент.xlsx')

      expect(stageTips('клиент.xlsx')[0]).toContain('Создано заявок: 0 из 5 строк')
      expect(stageTips('клиент.xlsx').join(' ')).not.toContain('ждут ответа')
      expect(within(row('клиент.xlsx')).getByText('Ждут ответа: 5')).toBeTruthy()
      expect(row('клиент.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
    })

    it('«Коды получены» из received, «Коды создаются» — на обработке и с кодами, «Отклонено: N» — во «Внимании» и в «Ваш ход»', async () => {
      const sent = { rows: 10, ready: 10, checkedRows: 10, sent: 10 }
      files.mockResolvedValue([...list().slice(0, 2),
        summary({ id: 40, name: 'коды.xlsx', ...sent, received: 6, processing: 2, rejected: 2 }),
        summary({ id: 41, name: 'в обработке.xlsx', ...sent, received: 3, processing: 7 })])
      const { user } = await openList(moderator)

      expect(stageTips('коды.xlsx')[3]).toBe('Коды получены: 6 из 10 строк · отклонено: 2')
      expect(stageCells('коды.xlsx').slice(1, 4)).toEqual(['10 100%', '8 80%', '6 60%'])
      expect(stageCells('в обработке.xlsx').slice(1, 4)).toEqual(['10 100%', '10 100%', '3 30%'])
      const rejected = within(row('коды.xlsx')).getByText('Отклонено: 2')
      expect([rejected.className, rejected.getAttribute('data-tip')]).toEqual(['badge warn', 'Строк отклонено: 2'])
      expect(row('коды.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('Нужно действие')
      expect(row('в обработке.xlsx').querySelector('td.mkl-state-col .badge')?.textContent).toBe('На модерации')
      await user.click(screen.getByRole('button', { name: 'Отклонено: 2' }))
      expect(bodyRows()).toEqual(['коды.xlsx'])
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

      it.each<[User['role'], boolean]>([['client', true], ['supplier', true], ['moderator', true], ['admin', false], ['importer', false]])('готовый черновик, автор — %s: «Отправьте на модерацию» во «Внимании» и жёлтый этап «Модерировано» — кроме администратора и импортёра', async (role, turn) => {
        files.mockResolvedValue([summary({ id: 1, name: 'черновик.xlsx', rows: 10, ready: 10, createdBy: 9, checked: true })])
        await openList({ ...admin, id: 9, role }, 'черновик.xlsx')

        expect(mine('черновик.xlsx')).toEqual(Array(4).fill(turn ? [1] : []))
        expect(stageTips('черновик.xlsx')[1]).toBe(turn ? 'Модерировано: 0 из 10 строк · ваш ход' : 'Модерировано: 0 из 10 строк')
        expect(row('черновик.xlsx').querySelector('td.mkl-attention-col')?.textContent).toBe(turn ? 'Отправьте на модерацию' : 'Всё в порядке')
        expect(row('черновик.xlsx').querySelector('td.mkl-state-col')?.textContent).toBe('Черновик')
        expect(chips()).toEqual(turn ? ['Отправьте на модерацию: 1'] : [])
      })

      it.each([['администратор', admin], ['импортёр', { ...importer, id: 8 }]])('%s: вид тот же, жёлтый — этап 0, где вопросы ждут его', async (_, actor) => {
        await openList(actor, 'коды.xlsx')

        expect(within(row('коды.xlsx')).getByText('Ждут ответа: 2')).toBeTruthy()
        const cells = [...row('коды.xlsx').querySelectorAll('td.mkl-stage-col')]
        expect(cells.map((cell) => cell.classList.contains('mkl-stage-mine'))).toEqual(cells.map((_, index) => index === 0))
        expect(cells.map((cell) => cell.querySelector('.progress.warn') !== null)).toEqual(cells.map((_, index) => index === 0))
        expect(stageTips('коды.xlsx').map((tip) => tip?.endsWith(' · ваш ход'))).toEqual(cells.map((_, index) => index === 0))
      })

      it('импортёр: принять, ввести в оборот, передать — жёлтые этапы 8–10 и плашки с подсказкой про «Приёмку»', async () => {
        files.mockResolvedValue([summary({ id: 1, name: 'у импортёра.xlsx', ...sent, applied: 10, shipped: 10, accepted: 10, importer: 6, circulated: 3, handed: 1, holdsCodes: true, importerWaiting: 4, toCirculate: 3, toHand: 2 })])
        await openList({ ...importer, id: 8 }, 'у импортёра.xlsx')

        expect(mine('у импортёра.xlsx')).toEqual(Array(4).fill([7, 8, 9]))
        expect(stageTips('у импортёра.xlsx').slice(7)).toEqual(['У импортёра: 6 из 10 строк · ваш ход', 'Введено в оборот: 3 из 10 строк · ваш ход', 'У клиента: 1 из 10 строк · ваш ход'])
        expect([...row('у импортёра.xlsx').querySelectorAll('td.mkl-attention-col .badge')].map((badge) => [badge.textContent, badge.getAttribute('data-tip')]))
          .toEqual(['Примите коды: 4', 'Введите в оборот: 3', 'Передайте клиенту: 2'].map((label) => [label, 'Делается в «Приёмке»']))
      })

      it('клиент: в заказе, который создал импортёр, нанести и отправить — не его ход; переданные ему коды — его', async () => {
        const own = { ...sent, clientId: 3, createdBy: 8, applied: 6, shipped: 1, importerActs: true }
        files.mockResolvedValue([summary({ id: 2, name: 'ждёт импортёра.xlsx', ...own }), summary({ id: 1, name: 'ждёт клиента.xlsx', ...own, clientWaiting: 1 })])
        await openList({ ...admin, id: 3, role: 'client' }, 'ждёт клиента.xlsx')

        expect(mine('ждёт импортёра.xlsx')).toEqual(Array(4).fill([]))
        expect(mine('ждёт клиента.xlsx')).toEqual(Array(4).fill([9]))
        expect(chips()).toEqual(['Примите коды: 1'])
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

  describe('кнопка «Склад»', () => {
    it('администратору — есть, ведёт на склад маркировок', async () => {
      const { user } = await openList()

      await user.click(screen.getByRole('button', { name: 'Склад' }))

      expect(window.location.pathname).toBe('/marking/warehouse')
    })

    it('импортёру кнопки нет', async () => {
      await openList(importer)

      expect(screen.queryByRole('button', { name: 'Склад' })).toBeNull()
    })
  })

  describe('чей ход и поиск', () => {
    it('импортёр: заказ, где у него только коды, — в «Моих», но чужие вопросы не ждут его; взятый им и отправленный — ждут', async () => {
      const extra = { rows: 5, ready: 5, waiting: 2, sent: 5, ask: 4, remarks: 1, createdBy: 3, holdsCodes: true }
      files.mockResolvedValue([
        summary({ id: 2, name: 'ведёт сам.xlsx', ...extra, importerId: 8 }),
        summary({ id: 1, name: 'только коды.xlsx', ...extra }),
      ])
      const { user } = await openList({ ...admin, id: 8, role: 'importer' }, 'только коды.xlsx')

      expect(row('только коды.xlsx').querySelector('td.mkl-attention-col')?.textContent).toBe('Всё в порядке')
      expect(row('ведёт сам.xlsx').querySelector('td.mkl-attention-col')?.textContent).toBe('Ждут ответа: 2Замечаний: 1')
      expect([scopeSelect()?.value, bodyRows()]).toEqual(['mine', ['ведёт сам.xlsx', 'только коды.xlsx']])
      expect(chips()).toEqual(['Ждут ответа: 2', 'Замечаний: 1'])
      await user.click(chip('Ждут ответа'))
      expect(bodyRows()).toEqual(['ведёт сам.xlsx'])
    })

    it('клиент: чужой заказ (создал сотрудник) — не его ход: плашка, «Ваш ход» и «Внимание»; свой отправленный — ход не его: «Ждут ответа» нет, замечания видны', async () => {
      const extra = { rows: 5, ready: 3, ask: 4, remarks: 1, aiSkipped: true }
      files.mockResolvedValue([
        summary({ id: 4, name: 'свой.xlsx', createdBy: 9, ...extra, sent: 5 }),
        summary({ id: 3, name: 'вопросы.xlsx', createdBy: 8, ...extra }),
        summary({ id: 2, name: 'возврат.xlsx', createdBy: 8, rows: 5, ready: 5, returnedAt: local(2026, 10, 28, 12, 0) }),
        summary({ id: 1, name: 'получен.xlsx', createdBy: 8, ...extra, received: 4, rejected: 1 }),
      ])
      await openList({ ...admin, id: 9, role: 'client' }, 'свой.xlsx')

      const texts = (name: string) => ['td.mkl-state-col', 'td.mkl-attention-col'].map((part) => row(name).querySelector(part)?.textContent)
      expect(texts('свой.xlsx')).toEqual(['На модерации', 'Замечаний: 1ИИ не проверял'])
      expect(texts('вопросы.xlsx')).toEqual(['В работе', 'Всё в порядке'])
      expect(texts('возврат.xlsx')).toEqual(['В работе', 'Всё в порядке'])
      expect(stageTips('возврат.xlsx')[1]).toBe('Модерировано: 0 из 5 строк')
      expect(texts('получен.xlsx')).toEqual(['Маркировки получены', 'Отклонено: 1'])
      expect(turnGroup()?.textContent).toBe(NOTHING)
      expect(shownText()).toBe('Показано 4 из 4')
    })

    describe('плашки «Ваш ход» — шаги зрителя, нажатая оставляет заказы с этим шагом', () => {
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
      // Клиенту и поставщику сервер отдаёт только их заказы; holdsCodes и toCirculate — только тому, кто держит коды.
      const seenBy = (id: number) => orders().filter((item) => id !== 3 || item.createdBy === 3).map((item) => ({ ...item, holdsCodes: id === 8 && item.id === 2, toCirculate: id === 8 && item.id === 2 ? 5 : 0 }))
      it.each<[string, User['role'], number, [string, string[]][]]>([
        ['клиент', 'client', 3, [['Исправьте и отправьте снова: 1', ['возврат.xlsx']], ['Нанесите коды: 5', ['нанести.xlsx']]]],
        ['поставщик', 'supplier', 3, [['Исправьте и отправьте снова: 1', ['возврат.xlsx']], ['Нанесите коды: 5', ['нанести.xlsx']]]],
        ['импортёр, ведёт и держит коды, не введённые в оборот', 'importer', 8, [['Введите в оборот: 5', ['оборот.xlsx']]]],
        ['импортёр, чужие заказы', 'importer', 9, []],
        ['администратор', 'admin', 7, [['Ждут ответа: 2', ['вопросы.xlsx']], ['Нанесите коды: 5', ['без входа.xlsx']]]],
        ['модератор', 'moderator', 7, [['Ждут ответа: 2', ['вопросы.xlsx']], ['Нанесите коды: 5', ['без входа.xlsx']]]],
        ['модератор, автор возвращённого', 'moderator', 3, [['Исправьте и отправьте снова: 1', ['возврат.xlsx']]]],
      ])('%s', async (_, role, id, expected) => {
        files.mockResolvedValue(seenBy(id))
        const { user } = await openList({ ...admin, id, role }, 'оборот.xlsx')
        if (scopeSelect()) await chooseScope(user, 'Все заказы')
        expect(chips()).toEqual(expected.map(([label]) => label))
        for (const [label, names] of expected) {
          await user.click(screen.getByRole('button', { name: label }))
          expect(bodyRows()).toEqual(names)
        }
      })
    })

    it('поиск по клиенту заказа (не создателю) и по имени файла без учёта регистра и ё/е; ничего не нашлось — сообщение', async () => {
      const { user } = await openList(moderator)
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
      // «Ваш ход» — по всему списку, поиск его не меняет.
      expect(chips()).toEqual(['Ждут ответа: 33', 'Замечаний: 2', 'Проверьте таблицу: 1'])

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

    it('страница — в адресе (?page=2): после обновления страницы та же; первая в адрес не пишется', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(admin, 'Заказ 30.xlsx')
      await user.click(screen.getByRole('button', { name: '2' }))
      expect(window.location.search).toBe('?page=2')
      cleanup()

      const again = await openList(admin, 'Заказ 5.xlsx')
      expect(numbers()).toEqual(['26', '27', '28', '29', '30'])
      await again.user.click(screen.getByRole('button', { name: '1' }))
      expect(window.location.search).toBe('')
    })

    it('поиск — на первую страницу', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(moderator, 'Заказ 30.xlsx')

      await user.click(screen.getByRole('button', { name: '2' }))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'заказ')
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
    it('«Создать заказ» сразу открывает окно выбора файла — без отдельного окна', async () => {
      const { user } = await openList()
      const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

      await user.click(screen.getByRole('button', { name: 'Создать заказ' }))

      expect(click).toHaveBeenCalledTimes(1)
      expect(click.mock.contexts[0]).toBe(fileInput())
      expect(fileInput().accept).toBe('.xlsx,.xls')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
    })

    it('у клиента выбран файл — окно «Импортёр заказа» без выбора клиента, без импортёра «Создать заказ» недоступна; во время загрузки кнопка недоступна и строка статуса; после — открыт новый заказ, а в списке, куда вернутся, выбранный шаг и поиск сброшены', async () => {
      const asked = summary({ id: 14, name: 'вопросы.xlsx', createdBy: 3, rows: 2, ready: 1 })
      files.mockResolvedValue([asked, ...list()])
      const { user } = await openList({ ...admin, id: 3, role: 'client' })
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      const upload = excel()
      await user.upload(fileInput(), upload)

      const dialog = await importerDialog()
      expect(within(dialog).getByText('новый.xlsx')).toBeTruthy()
      const select = await within(dialog).findByLabelText('Импортёр') as HTMLSelectElement
      expect([...select.options].map((option) => option.textContent)).toEqual(['Выберите', 'ТОО Импорт', 'Ли Импорт'])
      expect(within(dialog).queryByLabelText('Клиент')).toBeNull()
      expect(createButton(dialog).disabled).toBe(true)
      expect(createFile).not.toHaveBeenCalled()
      await chooseImporter(user)

      expect(screen.queryByRole('dialog')).toBeNull()
      expect(clients).not.toHaveBeenCalled()
      expect(createFile).toHaveBeenCalledTimes(1)
      expect(createFile).toHaveBeenCalledWith(upload, { importerId: 9 })
      expect(createFile.mock.calls[0][1]?.clientId).toBeUndefined()
      // Значение поля сброшено — тот же файл можно выбрать снова.
      expect(fileInput().value).toBe('')
      expect((screen.getByRole('button', { name: 'Загружаем файл…' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.queryByRole('button', { name: 'Создать заказ' })).toBeNull()
      expect(screen.getByRole('status').textContent)
        .toBe('Загружаем файл «новый.xlsx»: не закрывайте вкладку, пока он не загрузится')
      expect(screen.getByRole('link', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(window.location.pathname).toBe('/marking')

      await user.click(chip('Ждут ответа'))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'вопросы')
      expect(bodyRows()).toEqual(['вопросы.xlsx'])
      expect(listPath()).not.toBe('/marking')
      await act(async () => finish({ id: 15 } as MarkingFile))

      // Заказ открыт сразу; список заново не запрашивается — его перечитает сама страница списка, когда в неё вернутся.
      expect(window.location.pathname).toBe('/marking/15')
      expect(listPath()).toBe('/marking')
      expect(files).toHaveBeenCalledTimes(1)
    })

    it('администратор: после создания открыт новый заказ; в списке, куда вернутся, сброшены выбранный шаг, поиск и страница, список «Все» прежний', async () => {
      files.mockResolvedValue(many(30).map((item) => ({ ...item, ready: 0, waiting: 1 })))
      const { user } = await openList(admin, 'Заказ 30.xlsx')
      await user.click(chip('Ждут ответа'))
      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'заказ')
      await user.click(screen.getByRole('button', { name: '2' }))
      expect(numbers()[0]).toBe('26')
      expect(listPath()).not.toBe('/marking')
      createFile.mockResolvedValue({ id: 31 } as MarkingFile)

      await user.upload(fileInput(), excel())
      await chooseClient(user)

      await waitFor(() => expect(window.location.pathname).toBe('/marking/31'))
      expect(listPath()).toBe('/marking')
    })

    it('импортёр создал заказ из «Свободных» — открыт новый заказ, вернутся в список «Мои»', async () => {
      const free = summary({ id: 1, name: 'свободен.xlsx', createdBy: 3, sent: 1, free: true })
      files.mockResolvedValue([summary({ id: 2, name: 'свой.xlsx' }), free])
      const { user } = await openList(importer, 'свой.xlsx')
      await chooseScope(user, 'Свободные')
      createFile.mockResolvedValue({ id: 3 } as MarkingFile)

      await user.upload(fileInput(), excel())
      await chooseClient(user)

      await waitFor(() => expect(window.location.pathname).toBe('/marking/3'))
      expect(listPath()).toBe('/marking?scope=mine')
    })

    it('страницу закрыли, пока файл загружался, — ответ ничего не запрашивает и никуда не переводит', async () => {
      const { user } = await openList({ ...admin, id: 3, role: 'client' })
      let finish: (value: MarkingFile) => void = () => undefined
      createFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      await user.upload(fileInput(), excel())
      await chooseImporter(user)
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
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить' })) })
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
      expect((screen.getByRole('button', { name: 'Создать заказ' }) as HTMLButtonElement).disabled).toBe(false)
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
      expect(shownText()).toBe('Показано 3 из 3')
      expect(window.location.pathname).toBe('/marking')
    })

    it('есть выданные коды — они названы в подтверждении; коды у логистики — корзина недоступна, причина подсказкой', async () => {
      const done = { rows: 2, ready: 2, received: 2 }
      files.mockResolvedValue([summary({ id: 3, name: 'коды.xlsx', ...done }), summary({ id: 2, name: 'ушли.xlsx', ...done, shipped: 1 }), summary({ id: 1, name: 'ушла часть.xlsx', ...done, shippedPart: 1 })])
      const { user } = await openList(admin, 'коды.xlsx')
      const trash = (name: string) => within(row(name)).getByRole('button', { name: 'Удалить заказ' }) as HTMLButtonElement

      expect(['ушли.xlsx', 'ушла часть.xlsx'].map((name) => [trash(name).disabled, trash(name).getAttribute('data-tip')])).toEqual(Array(2).fill([true, 'Коды заказа уже отправлены']))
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

    it('в заказе есть строки «Коды нанесены» (409) — текст сервера как есть, заказ остаётся в списке', async () => {
      const text = 'В заказе есть строки с отметкой «Коды нанесены»: удалить заказ нельзя, пока отметку не сняли'
      deleteFile.mockRejectedValue(Object.assign(new Error(text), { status: 409 }))
      const { user } = await openList()
      await user.click(within(row('заказ.xlsx')).getByRole('button', { name: 'Удалить заказ' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Удалить заказ?' })).getByRole('button', { name: 'Удалить заказ' }))
      expect(await screen.findByText(text)).toBeTruthy()
      expect(files).toHaveBeenCalledTimes(2)
      expect(screen.getByText(text)).toBeTruthy()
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
      await chooseScope(user, 'Все заказы')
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
    it('по умолчанию «Мои»; выбор списка — в шапке карточки, без счётчиков; смена списка меняет строки и «Ваш ход»', async () => {
      const { user } = await openList(petr, 'свой.xlsx')

      const select = scopeSelect() as HTMLSelectElement
      expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([['mine', 'Мои заказы'], ['free', 'Свободные'], ['all', 'Все заказы']])
      expect(select.closest('.mkl-card-head')).not.toBeNull()
      expect(select.value).toBe('mine')
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx'])
      expect(chips()).toEqual(['Свободные заказы: 1'])

      await chooseScope(user, 'Свободные')
      expect(bodyRows()).toEqual(['свободен.xlsx'])
      // Вопросы свободного заказа — ещё не его работа; «ничего не нужно» рядом с «Взять в работу» не пишется: блока нет.
      expect(turnGroup()).toBeNull()

      await chooseScope(user, 'Все заказы')
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx', 'свободен.xlsx', 'чужой.xlsx', 'черновик.xlsx'])
      expect(chips()).toEqual(['Свободные заказы: 1'])
    })

    it('поиск — внутри выбранного списка', async () => {
      const { user } = await openList(petr, 'свой.xlsx')

      await user.type(screen.getByRole('searchbox', { name: 'Поиск заказов' }), 'чужой')
      expect(bodyRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
      await chooseScope(user, 'Все заказы')
      expect(bodyRows()).toEqual(['чужой.xlsx'])
    })

    it('пустой список «Свободные» — обычная пустая строка таблицы, а не зона загрузки', async () => {
      files.mockResolvedValue(team().filter((item) => !item.free))
      const { user } = await openList(petr, 'свой.xlsx')

      // Свободных нет — нет и плашки.
      expect(turnGroup()?.textContent).toBe(NOTHING)
      await chooseScope(user, 'Свободные')

      expect(screen.getByRole('table')).toBeTruthy()
      expect(turnGroup()).toBeNull()
      expect(screen.queryByText('Перетащите Excel поставщика сюда')).toBeNull()
      expect(document.querySelector('tbody td')?.getAttribute('colspan')).toBe('17')
    })

    it('смена списка — на первую страницу', async () => {
      files.mockResolvedValue(many(30))
      const { user } = await openList(importer, 'Заказ 30.xlsx')

      await user.click(screen.getByRole('button', { name: '2' }))
      await chooseScope(user, 'Все заказы')

      expect(numbers()[0]).toBe('1')
    })

    it('столбец «Импортёр» после «Клиент»: имя (своё — с «(вы)»), «Свободен» со ссылкой «Взять в работу», иначе «—»', async () => {
      const { user } = await openList(petr, 'свой.xlsx')
      await chooseScope(user, 'Все заказы')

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
      expect(within(screen.getByRole('table')).queryByRole('combobox')).toBeNull()
      expect(employees).not.toHaveBeenCalled()
    })

    it('«Взять»: takeFile, заказ не открывается, на время запроса — загрузка, после — список перечитан', async () => {
      let finish: () => void = () => undefined
      takeFile.mockReturnValue(new Promise((resolve) => { finish = () => resolve(undefined) }))
      const { user } = await openList(petr, 'свой.xlsx')
      await chooseScope(user, 'Свободные')
      files.mockResolvedValue(team().map((item) => item.id === 3 ? { ...item, free: false, importerId: 8, importerName: 'Пётр' } : item))

      await user.click(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }))

      expect(takeFile).toHaveBeenCalledWith(3)
      expect(window.location.pathname).toBe('/marking')
      expect(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }).getAttribute('aria-busy')).toBe('true')

      await act(async () => finish())

      expect(files).toHaveBeenCalledTimes(2)
      expect(bodyRows()).toEqual(['Здесь заказов нет'])
      // Взятый заказ — в «Моих», и его вопросы теперь ждут импортёра.
      await chooseScope(user, 'Мои заказы')
      expect(bodyRows()).toEqual(['свой.xlsx', 'принят.xlsx', 'свободен.xlsx'])
      expect(chips()).toEqual(['Ждут ответа: 2'])
      expect(window.location.pathname).toBe('/marking')
    })

    it('ошибка «Взять» — сообщение сервера в тосте, заказ свободен', async () => {
      takeFile.mockRejectedValue(new Error('Заказ уже взял другой импортер'))
      const { user } = await openList(petr, 'свой.xlsx')
      await chooseScope(user, 'Свободные')

      await user.click(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' }))

      expect(await screen.findByText('Заказ уже взял другой импортер')).toBeTruthy()
      expect(document.getElementById('toast-region')?.textContent).toContain('Заказ уже взял другой импортер')
      expect(within(importerCell('свободен.xlsx')).getByRole('button', { name: 'Взять в работу' })).toBeTruthy()
    })
  })

  it('свободный, где всё уже получено, — «—» вместо «Свободен», без «Взять в работу» и не в «Свободных»', async () => {
    files.mockResolvedValue([summary({ id: 3, name: 'готов.xlsx', createdBy: 3, free: true, ...sentOrder, received: 5 }), ...team().slice(0, 1)])
    const { user } = await openList(petr, 'свой.xlsx')
    expect(turnGroup()?.textContent).toBe(NOTHING)
    await chooseScope(user, 'Свободные')
    expect(bodyRows()).toEqual(['Здесь заказов нет'])
    await chooseScope(user, 'Все заказы')
    expect(importerCell('готов.xlsx').textContent).toBe('—')
    expect(within(importerCell('готов.xlsx')).queryByRole('button')).toBeNull()
  })

  it('поставщик: столбец «Импортёр» — компания просто текстом, нет — «—»; переключателя списков нет', async () => {
    files.mockResolvedValue([summary({ id: 41, name: 'с импортёром.xlsx', createdBy: 3, importerId: 8, importerName: 'ТОО Импорт' }), summary({ id: 42, name: 'старый.xlsx', createdBy: 3 })])
    await openList({ ...admin, id: 3, role: 'supplier' }, 'старый.xlsx')
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toContain('Импортёр')
    expect(importerCell('с импортёром.xlsx').textContent).toBe('ТОО Импорт')
    expect(importerCell('старый.xlsx').textContent).toBe('—')
    expect(within(importerCell('с импортёром.xlsx')).queryByRole('combobox')).toBeNull()
    expect(scopeSelect()).toBeNull()
    expect(employees).not.toHaveBeenCalled()
  })

  it('клиент: столбец «Импортёр» — компания просто текстом, нет — «—»; переключателя списков нет', async () => {
    files.mockResolvedValue([summary({ id: 41, name: 'с импортёром.xlsx', createdBy: 3, importerId: 8, importerName: 'ТОО Импорт' }), summary({ id: 42, name: 'старый.xlsx', createdBy: 3 })])
    await openList({ ...admin, id: 3, role: 'client' }, 'старый.xlsx')
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toContain('Импортёр')
    expect(importerCell('с импортёром.xlsx').textContent).toBe('ТОО Импорт')
    expect(importerCell('старый.xlsx').textContent).toBe('—')
    expect(within(importerCell('с импортёром.xlsx')).queryByRole('combobox')).toBeNull()
    expect(scopeSelect()).toBeNull()
    expect(employees).not.toHaveBeenCalled()
  })

  it('модератор: ни переключателя, ни столбца «Импортёр» — все заказы', async () => {
    await openList({ ...admin, id: 3, role: 'moderator' }, 'свой.xlsx')
    expect(scopeSelect()).toBeNull()
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).not.toContain('Импортёр')
    expect(document.querySelector('.mkl-importer-col')).toBeNull()
    expect(bodyRows()).toHaveLength(5)
    expect(employees).not.toHaveBeenCalled()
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

  describe('администратор', () => {
    beforeEach(() => {
      employees.mockResolvedValue([employee(8, 'Пётр'), employee(9, 'Иван'), employee(10, 'Анна', 'moderator'), employee(11, 'Олег', 'importer', true)])
    })
    const pick = (name: string) => within(importerCell(name)).queryByRole('combobox') as HTMLSelectElement | null
    // Выбор импортёра появляется, когда пришли сотрудники; «Список заказов» — тоже combobox, но есть сразу.
    const picksShown = () => screen.findAllByRole('combobox', { name: /^Импортёр заказа/ })
    const optionsOf = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)

    it('пока файл обрабатывается, импортёра не сменить', async () => {
      files.mockResolvedValue([summary({ id: 15, name: 'новый.xlsx', createdBy: 4, importerId: 8, importerName: 'ТОО Импорт', parsing: true })])
      await openList(admin, 'новый.xlsx')
      await vi.waitFor(() => expect(pick('новый.xlsx')?.disabled).toBe(true))
    })

    it('по умолчанию «Все»; выбор импортера — у свободных, принятых и собственных заказов импортёра (у них без «Свободен»), у черновика — текст', async () => {
      await openList(admin, 'свой.xlsx')

      expect(scopeSelect()?.value).toBe('all')
      expect(bodyRows()).toHaveLength(5)
      expect(chips()).toEqual(['Ждут ответа: 2', 'Свободные заказы: 1'])
      expect(employees).toHaveBeenCalledTimes(1)
      await picksShown()
      // Собственный заказ импортёра не освобождают, а передают: «Свободен» нет.
      expect(optionsOf(pick('свой.xlsx') as HTMLSelectElement)).toEqual(['Пётр', 'Иван'])
      expect((pick('свой.xlsx') as HTMLSelectElement).value).toBe('8')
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
      await picksShown()

      expect(optionsOf(pick('свободен.xlsx') as HTMLSelectElement)).toEqual(['Свободен', 'Восток', 'Запад', 'Олег'])
      expect((pick('чужой.xlsx') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Запад')
    })

    it('выбор импортера — assignFile и перечитать список; «Свободен» — releaseFile; заказ не открывается', async () => {
      const { user } = await openList(admin, 'свой.xlsx')
      await picksShown()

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
      await picksShown()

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

      expect(within(screen.getByRole('table')).queryByRole('combobox')).toBeNull()
      expect(importerCell('чужой.xlsx').textContent).toBe('Иван')
      expect(importerCell('свободен.xlsx').querySelector('.status-dot')?.textContent).toBe('Свободен')
      expect(within(importerCell('свободен.xlsx')).queryByRole('button', { name: 'Взять в работу' })).toBeNull()
    })

    // Заказ создал сам импортёр (11, Олег, отключён; 8, Пётр, действует): администратор передаёт заказ другому импортёру.
    describe('собственный заказ импортёра — передача', () => {
      const TITLE = 'Передать заказ другому импортёру?'
      const orphan = summary({ id: 6, name: 'олега.xlsx', createdBy: 11, createdByName: 'Олег', importerId: 11, importerName: 'Олег' })
      beforeEach(() => {
        employees.mockResolvedValue([{ ...employee(8, 'Пётр'), company: 'Восток' }, employee(9, 'Иван'), employee(11, 'Олег', 'importer', true)])
        files.mockResolvedValue([orphan, ...team()])
      })

      it('выбор есть: стоит автор (и отключённый), в вариантах — действующие импортёры, «Свободен» нет', async () => {
        await openList(admin, 'олега.xlsx')
        await picksShown()

        const select = pick('олега.xlsx') as HTMLSelectElement
        expect(optionsOf(select)).toEqual(['Восток', 'Иван', 'Олег'])
        expect(select.value).toBe('11')
        expect(select.disabled).toBe(false)
        expect(optionsOf(pick('свой.xlsx') as HTMLSelectElement)).toEqual(['Восток', 'Иван'])
        expect((pick('свой.xlsx') as HTMLSelectElement).value).toBe('8')
      })

      it('заказ действующего импортёра — то же окно; «Передать заказ» — assignFile', async () => {
        const { user } = await openList(admin, 'свой.xlsx')
        await picksShown()

        await user.selectOptions(pick('свой.xlsx') as HTMLSelectElement, 'Иван')

        const dialog = within(await screen.findByRole('dialog', { name: TITLE }))
        expect(dialog.getByText('Заказ «свой.xlsx» станет заказом импортёра «Иван»: он сможет править и удалить его и отправлять коды за клиента.')).toBeTruthy()
        expect(assignFile).not.toHaveBeenCalled()
        await user.click(dialog.getByRole('button', { name: 'Передать заказ' }))

        await vi.waitFor(() => expect(files).toHaveBeenCalledTimes(2))
        expect(assignFile.mock.calls).toEqual([[5, 9]])
        expect(releaseFile).not.toHaveBeenCalled()
      })

      it.each([
        { option: 'Восток', id: 8, shown: 'компания' },
        { option: 'Иван', id: 9, shown: 'имя, если компании нет' },
      ])('выбран другой импортёр — окно с файлом и импортёром ($shown); «Передать заказ» — assignFile и перечитать список', async ({ option, id }) => {
        const { user } = await openList(admin, 'олега.xlsx')
        await picksShown()

        await user.selectOptions(pick('олега.xlsx') as HTMLSelectElement, option)

        const dialog = within(await screen.findByRole('dialog', { name: TITLE }))
        expect(dialog.getByText(`Заказ «олега.xlsx» станет заказом импортёра «${option}»: он сможет править и удалить его и отправлять коды за клиента.`)).toBeTruthy()
        expect(assignFile).not.toHaveBeenCalled()

        // Сервер передал заказ целиком: он теперь собственный у действующего импортёра.
        files.mockResolvedValue([{ ...orphan, createdBy: id, importerId: id, importerName: option }, ...team()])
        await user.click(dialog.getByRole('button', { name: 'Передать заказ' }))

        // Заказ и дальше можно передать: выбор остаётся, отключённого прежнего автора в вариантах уже нет.
        await vi.waitFor(() => expect(pick('олега.xlsx')?.value).toBe(String(id)))
        expect(optionsOf(pick('олега.xlsx') as HTMLSelectElement)).toEqual(['Восток', 'Иван'])
        expect(assignFile.mock.calls).toEqual([[6, id]])
        expect(files).toHaveBeenCalledTimes(2)
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(releaseFile).not.toHaveBeenCalled()
        expect(window.location.pathname).toBe('/marking')
      })

      it('«Отмена» — запроса нет, в выборе прежний автор', async () => {
        const { user } = await openList(admin, 'олега.xlsx')
        await picksShown()

        await user.selectOptions(pick('олега.xlsx') as HTMLSelectElement, 'Иван')
        await user.click(within(await screen.findByRole('dialog', { name: TITLE })).getByRole('button', { name: 'Отмена' }))

        await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(assignFile).not.toHaveBeenCalled()
        expect(files).toHaveBeenCalledTimes(1)
        expect((pick('олега.xlsx') as HTMLSelectElement).value).toBe('11')
      })

      it('заказ клиента, закреплённый за отключённым импортёром, — как прежде: «Свободен» есть, смена без окна', async () => {
        files.mockResolvedValue([summary({ id: 7, name: 'клиента.xlsx', createdBy: 3, importerId: 11, importerName: 'Олег' })])
        const { user } = await openList(admin, 'клиента.xlsx')
        await picksShown()
        expect(optionsOf(pick('клиента.xlsx') as HTMLSelectElement)).toEqual(['Свободен', 'Восток', 'Иван', 'Олег'])

        await user.selectOptions(pick('клиента.xlsx') as HTMLSelectElement, 'Иван')

        await vi.waitFor(() => expect(files).toHaveBeenCalledTimes(2))
        expect(assignFile.mock.calls).toEqual([[7, 9]])
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      it('импортёру выбора нет — просто имя', async () => {
        const { user } = await openList(petr, 'свой.xlsx')
        await chooseScope(user, 'Все заказы')

        expect(importerCell('олега.xlsx').textContent).toBe('Олег')
        expect(within(screen.getByRole('table')).queryByRole('combobox')).toBeNull()
        expect(employees).not.toHaveBeenCalled()
      })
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

// Уведомление из колокольчика ведёт на уже открытый список (navigate с refresh): заказ, который сняли с импортёра, в прежнем
// списке ещё стоит.
describe('MarkingListPage: открыть заново', () => {
  it('переход с refresh на тот же адрес — список перечитывается без «Загружаем…»; без refresh — нет', async () => {
    await openList()
    expect(files).toHaveBeenCalledTimes(1)
    files.mockResolvedValue([summary({ id: 11, name: 'Ёлки.xlsx' })])

    act(() => navigate('/marking', { search: true }))
    expect(files).toHaveBeenCalledTimes(1)

    act(() => navigate('/marking', { search: true, refresh: true }))
    expect(screen.queryByText('Загружаем…')).toBeNull()
    await waitFor(() => expect(screen.queryByRole('link', { name: 'заказ.xlsx' })).toBeNull())
    expect(screen.getByRole('link', { name: 'Ёлки.xlsx' })).toBeTruthy()
    expect(files).toHaveBeenCalledTimes(2)
  })
})
