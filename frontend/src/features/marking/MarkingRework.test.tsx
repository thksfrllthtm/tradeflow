// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { User } from '@/shared/types/user'
import { MarkingPage } from './MarkingPage'
import { MarkingCheck, MarkingFile, MarkingRow, markingApi } from './markingApi'
import { importerStockApi } from './importerStockApi'
import { clientShipmentsApi } from './clientShipmentsApi'
import { importerShipmentsApi } from './importerShipmentsApi'
import { shipmentsApi } from './shipmentsApi'

// Правка отправленного заказа: просьбы владельца изменить строку с кодами и добавить строки, ответы импортёра, правка
// открытых строк, добавленные вручную строки. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: {
  file: vi.fn(), saveFile: vi.fn(), checkFile: vi.fn(), photos: vi.fn(), photoUrl: vi.fn(), photoNames: vi.fn(), applyRules: vi.fn(), submitFile: vi.fn(), setStages: vi.fn(),
  rowCodesUrl: vi.fn(), codesUrl: vi.fn(), clients: vi.fn(),
  askRowEdit: vi.fn(), cancelRowEdit: vi.fn(), decideRowEdit: vi.fn(), closeRowEdit: vi.fn(), addRow: vi.fn(), askRows: vi.fn(), cancelRows: vi.fn(), decideRows: vi.fn(), uploadRowPhoto: vi.fn(),
} }))
vi.mock('./shipmentsApi', async (importOriginal) => ({ ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { shipments: vi.fn(), fileShipments: vi.fn() } }))
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn() } }))
vi.mock('./importerStockApi', () => ({ importerStockApi: { stock: vi.fn() } }))
vi.mock('./clientShipmentsApi', () => ({ clientShipmentsApi: { shipments: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const api = vi.mocked(markingApi)

// Заказ создал клиент 5 (или поставщик 5), ведёт импортёр 9.
const client: User = { id: 5, name: 'Клиент', email: 'client@example.com', role: 'client' }
const supplier: User = { ...client, role: 'supplier' }
const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const lead: User = { id: 9, name: 'Импортёр', email: 'importer@example.com', role: 'importer' }
const owners: [string, User][] = [['клиент', client], ['поставщик', supplier]]
const staff: [string, User][] = [['администратор', admin], ['ведущий импортёр', lead]]

// Строка файла: заполненная или (ask) с двумя вопросами — марка и артикул. codes — с выданными кодами.
const row = (sourceRow: number, extra: Partial<MarkingRow> = {}): MarkingRow => ({ sourceRow, cells: {
  brand: { source: 'Nike', value: 'Nike', status: 'ok' }, article: { source: `A${sourceRow}`, value: `A${sourceRow}`, status: 'ok' },
}, ...extra })
const ask = (sourceRow: number, extra: Partial<MarkingRow> = {}): MarkingRow => ({ sourceRow, cells: {
  brand: { source: '', value: '', status: 'ask' }, article: { source: '', value: '', status: 'ask' },
}, ...extra })
const codes = { stage: 'received', marks: 8, locked: true } as const

const sentFile = (rows: MarkingRow[], extra: Partial<MarkingFile> = {}): MarkingFile => ({
  id: 12, check: null, hasSource: true, photoKinds: true, rulesApplied: true, sent: true, createdBy: 5, returnedAt: null, clientOrder: true, marksOpenedAt: null, importerActs: false,
  createdByName: 'Клиент', clientId: 5, clientName: 'Клиент', createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z',
  importerId: 9, importerName: 'Импортёр', free: false, codePath: {}, rowsAsked: 0, rowsNote: '', fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', ai: { used: [], error: '' },
  fields: [{ key: 'brand', title: 'Торговая марка', options: ['Nike', 'Adidas'] }, { key: 'article', title: 'Артикул' }], rows, ...extra,
})
const checked = (extra: Partial<MarkingCheck> = {}): MarkingCheck => ({ remarks: [], checked: 1, ai: { used: [], error: '' }, ...extra })
// Строка с кодами и пустая строка, добавленная вручную, — её можно править.
const withAdded = (extra: Partial<MarkingRow> = {}) => [row(2, codes), ask(3, { edit: 'open', added: true, ...extra })]

let confirmSpy: MockInstance<(message?: string) => boolean>
beforeEach(() => {
  vi.resetAllMocks()
  api.photos.mockResolvedValue({})
  api.saveFile.mockResolvedValue(undefined)
  api.submitFile.mockResolvedValue(undefined)
  api.uploadRowPhoto.mockResolvedValue(undefined)
  vi.mocked(shipmentsApi.shipments).mockResolvedValue([])
  vi.mocked(shipmentsApi.fileShipments).mockResolvedValue([])
  vi.mocked(importerShipmentsApi.stock).mockResolvedValue([])
  vi.mocked(importerStockApi.stock).mockResolvedValue([])
  vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([])
  // useConfirm без ConfirmProvider — window.confirm: по умолчанию «да».
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { cleanup(); confirmSpy.mockRestore() })

async function open(actor: User, result: MarkingFile) {
  api.file.mockResolvedValue(result)
  const user = userEvent.setup()
  render(<MarkingPage user={actor} fileId={12} onLogout={() => undefined} />)
  await screen.findByRole('grid')
  return user
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull()
// Строка таблицы по порядку (с 1), её статус, подсказка статуса и подписи кнопок правки в «Операциях».
const tr = (n: number) => screen.getByRole('grid').querySelectorAll('tbody tr')[n - 1]
const stage = (n: number) => tr(n).querySelector('td.mk-stage')!
const editButtons = (n: number) => [...tr(n).querySelectorAll('td.mk-ops button')].map((item) => item.getAttribute('aria-label')).filter((label) => /изменить|правк|^Изменить/.test(label ?? ''))
const cell = (n: number, key: string) => document.querySelector<HTMLElement>(`[data-cell="${n - 1}|${key}"]`)!
// Окошко ячейки: первый щелчок делает её активной, второй — открывает.
async function openCell(user: ReturnType<typeof userEvent.setup>, n: number, key: string) {
  await user.click(cell(n, key))
  await user.click(cell(n, key))
  return screen.getByRole('dialog')
}
// Номера строк на экране и число у фильтра строк name в меню «Строки».
const shownRows = () => [...document.querySelectorAll('td.mk-row-no')].map((td) => td.textContent)
async function rowFilter(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(button(/^Строки: /))
  return within(screen.getByRole('menu', { name: 'Строки' })).getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
}

describe('просьба изменить строку с кодами', () => {
  describe.each(owners)('владелец отправленного заказа — %s', (_, owner) => {
    it('кнопка есть у строки с кодами; у нанесённой и отправленной недоступна с причиной; без кодов — нет', async () => {
      await open(owner, sentFile([row(2, codes), row(3, { ...codes, applied: true }), row(4, { ...codes, applied: true }), row(5, { locked: true })], { shippedRows: [4] }))
      expect([1, 2, 3, 4].map(editButtons)).toEqual([['Попросить изменить строку 1'], ['Попросить изменить строку 2'], ['Попросить изменить строку 3'], []])
      expect([1, 2, 3].map((n) => button(`Попросить изменить строку ${n}`).disabled)).toEqual([false, true, true])
      expect(button('Попросить изменить строку 2').dataset.tip).toBe('Сначала снимите отметку „Коды нанесены“')
      expect(button('Попросить изменить строку 3').dataset.tip).toBe('Коды строки уже отправлены')
    })
  })

  it('часть кодов строки ушла (codePath) — просить уже нельзя', async () => {
    await open(client, sentFile([row(2, codes), row(3)], { codePath: { 2: { shipped: 3, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }))
    expect(button('Попросить изменить строку 1').dataset.tip).toBe('Коды строки уже отправлены')
  })

  it('попросить: сначала вопрос («нет» — ничего не уходит), затем страница показывает файл из ответа', async () => {
    const user = await open(client, sentFile([row(2, codes), row(3, codes)]))
    confirmSpy.mockReturnValueOnce(false)
    await user.click(button('Попросить изменить строку 2'))
    expect(confirmSpy).toHaveBeenCalledWith('Попросить импортёра разрешить изменить строку?')
    expect(api.askRowEdit).not.toHaveBeenCalled()

    api.askRowEdit.mockResolvedValue(sentFile([row(2, codes), row(3, { ...codes, edit: 'asked' })]))
    await user.click(button('Попросить изменить строку 2'))
    await waitFor(() => expect(stage(2).textContent).toBe('Просит правку'))
    expect(api.askRowEdit.mock.calls).toEqual([[12, 3]])
    expect(stage(2).getAttribute('aria-description')).toBe('Ждёт ответа импортёра')
    expect([1, 2].map(editButtons)).toEqual([['Попросить изменить строку 1'], ['Отменить просьбу изменить строку 2']])
  })

  it('отменить просьбу — без вопроса; строка снова «Получена»', async () => {
    const user = await open(client, sentFile([row(2, { ...codes, edit: 'asked' }), row(3)]))
    api.cancelRowEdit.mockResolvedValue(sentFile([row(2, codes), row(3)]))
    await user.click(button('Отменить просьбу изменить строку 1'))
    await waitFor(() => expect(stage(1).textContent).toBe('Получена'))
    expect(api.cancelRowEdit.mock.calls).toEqual([[12, 2]])
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(editButtons(1)).toEqual(['Попросить изменить строку 1'])
  })

  it('отказали — статус прежний, причина в подсказке, попросить можно снова', async () => {
    const user = await open(client, sentFile([row(2, { ...codes, edit: 'refused', editNote: 'коды уже в печати' }), row(3)]))
    expect(stage(1).textContent).toBe('Получена')
    expect(stage(1).getAttribute('aria-description')).toBe('В правке отказано: коды уже в печати')
    api.askRowEdit.mockResolvedValue(sentFile([row(2, { ...codes, edit: 'asked' }), row(3)]))
    await user.click(button('Попросить изменить строку 1'))
    await waitFor(() => expect(stage(1).textContent).toBe('Просит правку'))
    expect(api.askRowEdit).toHaveBeenCalledWith(12, 2)
  })

  it('отказы — плашками владельцу, по одной на строку; «Понятно» убирает только свою', async () => {
    const refused = (sourceRow: number, editNote: string) => row(sourceRow, { ...codes, edit: 'refused', editNote })
    const user = await open(client, sentFile([row(2), refused(3, 'коды уже в печати'), refused(4, 'поздно')]))
    const first = screen.getByText('Импортёр отказал изменить строку 2: коды уже в печати')
    expect(screen.getByText('Импортёр отказал изменить строку 3: поздно')).toBeTruthy()
    api.cancelRowEdit.mockResolvedValue(sentFile([row(2), row(3, codes), refused(4, 'поздно')]))
    await user.click(within(first.closest<HTMLElement>('.alert')!).getByRole('button', { name: 'Понятно' }))
    await waitFor(() => expect(screen.queryByText(/^Импортёр отказал изменить строку 2/)).toBeNull())
    expect(api.cancelRowEdit.mock.calls).toEqual([[12, 3]])
    expect(screen.getByText('Импортёр отказал изменить строку 3: поздно')).toBeTruthy()
    expect(stage(2).getAttribute('aria-description')).toBeNull()
  })

  it.each<[string, User, Partial<MarkingFile>]>([
    ...staff.map(([name, actor]): [string, User, Partial<MarkingFile>] => [name, actor, {}]),
    ['клиент, заказ создал сотрудник', client, { createdBy: 7, clientOrder: false }],
  ])('плашки об отказе в правке нет: %s', async (_, actor, extra) => {
    await open(actor, sentFile([row(2, { ...codes, edit: 'refused', editNote: 'коды уже в печати' }), row(3)], extra))
    expect(screen.queryByText(/^Импортёр отказал изменить строку/)).toBeNull()
    noButton('Понятно')
  })

  it('сервер отказал (409) — его текст, строка и кнопка прежние', async () => {
    const user = await open(client, sentFile([row(2, codes), row(3)]))
    api.askRowEdit.mockRejectedValue(new Error('Коды строки уже нанесены'))
    await user.click(button('Попросить изменить строку 1'))
    expect(await screen.findByText('Коды строки уже нанесены')).toBeTruthy()
    expect(stage(1).textContent).toBe('Получена')
    expect(button('Попросить изменить строку 1').disabled).toBe(false)
  })

  describe.each(staff)('отвечает %s', (_, actor) => {
    const asked = () => sentFile([row(2, { ...codes, edit: 'asked' }), row(3, codes)])

    it('разрешить: после вопроса — решение без причины, строка «На правке» без кодов', async () => {
      const user = await open(actor, asked())
      expect(editButtons(1)).toEqual(['Разрешить изменить строку 1', 'Отказать в правке строки 1'])
      confirmSpy.mockReturnValueOnce(false)
      await user.click(button('Разрешить изменить строку 1'))
      expect(api.decideRowEdit).not.toHaveBeenCalled()

      api.decideRowEdit.mockResolvedValue(sentFile([row(2, { edit: 'open' }), row(3, codes)]))
      await user.click(button('Разрешить изменить строку 1'))
      await waitFor(() => expect(stage(1).textContent).toBe('На правке'))
      expect(confirmSpy).toHaveBeenLastCalledWith('Разрешить изменить строку?')
      expect(api.decideRowEdit.mock.calls).toEqual([[12, 2, true]])
      expect(editButtons(1)).toEqual(['Закрыть правку строки 1'])
    })

    it('закрыть правку: после вопроса — строка снова на модерации, кнопки больше нет', async () => {
      const user = await open(actor, sentFile([row(2, { edit: 'open' }), row(3, codes)]))
      expect(editButtons(1)).toEqual(['Закрыть правку строки 1'])
      confirmSpy.mockReturnValueOnce(false)
      await user.click(button('Закрыть правку строки 1'))
      expect(api.closeRowEdit).not.toHaveBeenCalled()

      api.closeRowEdit.mockResolvedValue(sentFile([row(2), row(3, codes)]))
      await user.click(button('Закрыть правку строки 1'))
      await waitFor(() => expect(editButtons(1)).toEqual([]))
      expect(confirmSpy).toHaveBeenLastCalledWith('Закрыть правку строки?')
      expect(api.closeRowEdit.mock.calls).toEqual([[12, 2]])
      expect(stage(1).textContent).not.toBe('На правке')
    })

    it('отказать: причина обязательна, «Отмена» ничего не отправляет', async () => {
      const user = await open(actor, asked())
      await user.click(button('Отказать в правке строки 1'))
      const box = () => within(screen.getByRole('dialog', { name: 'Отказать в правке' }))
      const refuse = () => box().getByRole<HTMLButtonElement>('button', { name: 'Отказать' })
      expect(refuse().disabled).toBe(true)
      await user.type(box().getByLabelText('Причина'), '   ')
      expect(refuse().disabled).toBe(true)
      await user.click(box().getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()

      await user.click(button('Отказать в правке строки 1'))
      await user.type(box().getByLabelText('Причина'), ' коды уже в печати ')
      expect(api.decideRowEdit).not.toHaveBeenCalled()
      api.decideRowEdit.mockResolvedValue(sentFile([row(2, { ...codes, edit: 'refused', editNote: 'коды уже в печати' }), row(3, codes)]))
      await user.click(refuse())
      await waitFor(() => expect(stage(1).textContent).toBe('Получена'))
      expect(api.decideRowEdit.mock.calls).toEqual([[12, 2, false, 'коды уже в печати']])
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('просьба по строке, которую владелец успел отметить нанесённой: разрешить нельзя (сервер ответил бы 409), отказать можно', async () => {
      await open(actor, sentFile([row(2, { ...codes, edit: 'asked', applied: true }), row(3, codes)]))
      expect(button('Разрешить изменить строку 1').disabled).toBe(true)
      expect(button('Разрешить изменить строку 1').dataset.tip).toBe('Коды строки нанесены: сначала отметку нужно снять')
      expect(button('Отказать в правке строки 1').disabled).toBe(false)
    })

    it('изменить без просьбы — снять статус строки; отправленную и нанесённую нельзя', async () => {
      const user = await open(actor, sentFile([row(2, codes), row(3, { ...codes, applied: true }), row(4, codes)], { shippedRows: [4] }))
      expect([1, 2, 3].map((n) => button(`Изменить строку ${n}`).disabled)).toEqual([false, true, true])
      expect([2, 3].map((n) => button(`Изменить строку ${n}`).dataset.tip)).toEqual(['Коды строки нанесены: сначала отметку нужно снять', 'Коды строки уже отправлены'])
      api.setStages.mockResolvedValue(sentFile([row(2), row(3, codes), row(4, codes)], { shippedRows: [4] }))
      await user.click(button('Изменить строку 1'))
      await waitFor(() => expect(editButtons(1)).toEqual([]))
      expect(confirmSpy).toHaveBeenCalledWith('Изменить строку?')
      expect(api.setStages.mock.calls).toEqual([[12, { rows: [2], stage: '' }]])
    })
  })

  describe('отклонённая строка: кодов нет, статус и причина — до отправки исправленной', () => {
    const rejected = { stage: 'rejected', stageNote: 'нет фото', locked: true } as const
    const opened = { ...rejected, locked: false, edit: 'open' } as const
    // Строка 3 файла отклонена, у строки 2 — открытые коды.
    const order = (extra: Partial<MarkingRow> = {}, file: Partial<MarkingFile> = {}) => sentFile([row(2, codes), row(3, { ...rejected, ...extra })], { marksOpenedAt: '2026-12-21T10:00:00Z', ...file })
    // Подтверждение — своим окном: виден его текст.
    async function openWithDialogs(actor: User, result: MarkingFile) {
      api.file.mockResolvedValue(result)
      const user = userEvent.setup()
      render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
      await screen.findByRole('grid')
      return user
    }
    const tip = (n: number) => stage(n).getAttribute('aria-description')

    it.each(owners)('просит %s: в вопросе о стирании кодов ни слова; отозвать можно', async (_, owner) => {
      const user = await openWithDialogs(owner, order())
      expect([1, 2].map(editButtons)).toEqual([['Попросить изменить строку 1'], ['Попросить изменить строку 2']])
      await user.click(button('Попросить изменить строку 2'))
      const box = screen.getByRole('dialog', { name: 'Попросить импортёра разрешить изменить строку?' })
      expect(box.textContent).toContain('После разрешения исправьте её и отправьте на модерацию.')
      expect(box.textContent).not.toMatch(/код/i)
      api.askRowEdit.mockResolvedValue(order({ edit: 'asked' }))
      await user.click(within(box).getByRole('button', { name: 'Попросить' }))
      await waitFor(() => expect(stage(2).textContent).toBe('Просит правку'))
      expect(api.askRowEdit.mock.calls).toEqual([[12, 3]])
      expect(tip(2)).toBe('Ждёт ответа импортёра. Причина отклонения: нет фото')
      expect(editButtons(2)).toEqual(['Отменить просьбу изменить строку 2'])
    })

    it('строку уже открыли (409) — текст сервера на странице', async () => {
      const user = await open(client, order())
      api.askRowEdit.mockRejectedValue(new Error('Строка уже открыта для правки'))
      await user.click(button('Попросить изменить строку 2'))
      expect(await screen.findByText('Строка уже открыта для правки')).toBeTruthy()
    })

    it('клиент чужого заказа (создал сотрудник) о правке отклонённой не просит', async () => {
      await open(client, order({}, { createdBy: 7, clientOrder: false }))
      expect([1, 2].map(editButtons)).toEqual([[], []])
    })

    describe.each(staff)('отвечает %s', (_, actor) => {
      it('без просьбы кнопки «Изменить» нет: строка и так открыта ему', async () => {
        await open(actor, order({ locked: false }))
        expect(editButtons(2)).toEqual([])
      })

      it('разрешить — без слов о кодах; строка «На правке», причина отклонения в подсказке; закрыть — останется отклонённой', async () => {
        const user = await openWithDialogs(actor, order({ locked: false, edit: 'asked' }))
        expect(tip(2)).toBe('Причина отклонения: нет фото')
        expect(editButtons(2)).toEqual(['Разрешить изменить строку 2', 'Отказать в правке строки 2'])
        await user.click(button('Разрешить изменить строку 2'))
        let box = screen.getByRole('dialog', { name: 'Разрешить изменить строку?' })
        expect(box.textContent).toContain('Владелец исправит её и отправит на модерацию.')
        expect(box.textContent).not.toMatch(/код/i)
        api.decideRowEdit.mockResolvedValue(order(opened))
        await user.click(within(box).getByRole('button', { name: 'Разрешить' }))
        await waitFor(() => expect(stage(2).textContent).toBe('На правке'))
        expect(tip(2)).toBe('Причина отклонения: нет фото')

        await user.click(button('Закрыть правку строки 2'))
        box = screen.getByRole('dialog', { name: 'Закрыть правку строки?' })
        expect(box.textContent).toContain('Владелец больше не сможет её менять: строка останется отклонённой.')
        api.closeRowEdit.mockResolvedValue(order({ locked: false }))
        await user.click(within(box).getByRole('button', { name: 'Закрыть правку' }))
        await waitFor(() => expect(stage(2).textContent).toBe('Отклонена'))
      })

      it('отказать — строка «Отклонена», в подсказке обе причины', async () => {
        const user = await open(actor, order({ locked: false, edit: 'asked' }))
        await user.click(button('Отказать в правке строки 2'))
        const box = within(screen.getByRole('dialog', { name: 'Отказать в правке' }))
        await user.type(box.getByLabelText('Причина'), 'поздно')
        api.decideRowEdit.mockResolvedValue(order({ locked: false, edit: 'refused', editNote: 'поздно' }))
        await user.click(box.getByRole('button', { name: 'Отказать' }))
        await waitFor(() => expect(stage(2).textContent).toBe('Отклонена'))
        expect(api.decideRowEdit.mock.calls).toEqual([[12, 3, false, 'поздно']])
        expect(tip(2)).toBe('Причина: нет фото. В правке отказано: поздно')
      })
    })

    it('владелец правит открытую: ненанесённые коды других строк не прячут «Проверить» и «Отправить на модерацию»; после отправки — «На модерации»', async () => {
      const user = await open(client, order(opened))
      expect(stage(2).textContent).toBe('На правке')
      expect(tip(2)).toBe('Причина отклонения: нет фото')
      api.checkFile.mockResolvedValue(checked())
      await user.click(button('Проверить'))
      api.file.mockResolvedValue(sentFile([row(2, codes), row(3, { locked: true })], { marksOpenedAt: '2026-12-21T10:00:00Z' }))
      await user.click(await screen.findByRole('button', { name: 'Отправить на модерацию' }))
      await waitFor(() => expect(stage(2).textContent).toBe('На модерации'))
      expect(api.submitFile).toHaveBeenCalledWith(12)
    })
  })

  it.each<[string, User, Partial<MarkingFile>]>([
    ['чужой импортёр', { ...lead, id: 11 }, {}],
    ['импортёр, заказ свободен', { ...lead, id: 11 }, { importerId: null, importerName: '', free: true }],
    ['логист', { ...lead, id: 13, role: 'cargo' }, { codePath: { 2: { shipped: 8, accepted: 8, importer: 0, circulated: 0, handed: 0 } } }],
    ['модератор', { ...admin, id: 14, role: 'moderator' }, {}],
    ['клиент, заказ создал сотрудник', client, { createdBy: 7, clientOrder: false }],
    ['владелец, заказ ещё обрабатывается', client, { parsing: true }],
  ])('кнопок правки, ответа на просьбу добавить строки — нет: %s', async (_, actor, extra) => {
    await open(actor, sentFile([row(2, { ...codes, edit: 'asked' }), row(3, codes)], { rowsAsked: 2, ...extra }))
    expect([1, 2].map(editButtons)).toEqual([[], []])
    noButton('Разрешить')
    noButton('Отказать')
    noButton('Отменить просьбу')
  })

  it.each<[string, User, Partial<MarkingFile>]>([
    ...owners.map(([name, actor]): [string, User, Partial<MarkingFile>] => [name, actor, {}]),
    ['чужой импортёр', { ...lead, id: 11 }, {}],
    ['модератор', { ...admin, id: 14, role: 'moderator' }, {}],
  ])('закрыть правку строки на правке нельзя: %s', async (_, actor, extra) => {
    await open(actor, sentFile([row(2, { edit: 'open' }), row(3, codes)], extra))
    noButton(/^Закрыть правку строки/)
  })
})

describe('владелец правит открытые строки', () => {
  // Строка 1 с кодами, 2 — на модерации (с вопросами), 3 — открыта для правки, 4 — открыта, с вопросами.
  const rows = () => [row(2, codes), ask(3, { locked: true }), row(4, { edit: 'open' }), ask(5, { edit: 'open' })]

  it.each(owners)('%s: открытая строка редактируется, закрытая — только просмотр с причиной', async (_, owner) => {
    const user = await open(owner, sentFile(rows()))
    expect([1, 2, 3, 4].map((n) => stage(n).textContent)).toEqual(['Получена', 'На модерации', 'На правке', 'На правке'])

    const closed = await openCell(user, 2, 'brand')
    expect(within(closed).queryByRole('option')).toBeNull()
    expect(closed.textContent).toContain('Строка на модерации: менять можно только строки на правке')
    await user.keyboard('{Escape}')
    const coded = await openCell(user, 1, 'brand')
    expect(within(coded).queryByRole('option')).toBeNull()
    expect(coded.textContent).toContain('Попросите импортёра снять статус «Получена»')
    await user.keyboard('{Escape}')

    await user.click(within(await openCell(user, 3, 'brand')).getByRole('option', { name: 'Adidas' }))
    await waitFor(() => expect(api.saveFile).toHaveBeenCalled(), { timeout: 3000 })
    const [id, sheet, saved, , changed, removed] = api.saveFile.mock.lastCall!
    expect([id, sheet, changed, removed]).toEqual([12, 'Лист1', [4], []])
    expect(saved.map((one) => one.cells.brand.value)).toEqual(['Nike', '', 'Adidas', ''])
  })

  it('открытых строк нет — страница только для чтения', async () => {
    const user = await open(client, sentFile([row(2, codes), row(3, { locked: true })]))
    noButton(/^Удалить строку/)
    noButton('Проверить')
    expect(within(await openCell(user, 2, 'brand')).queryByRole('option')).toBeNull()
  })

  it('удалить закрытую строку нельзя (с причиной), открытую — можно, но без отмены', async () => {
    api.file.mockResolvedValue(sentFile(rows()))
    const user = userEvent.setup()
    render(<ConfirmProvider><MarkingPage user={client} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
    await screen.findByRole('grid')
    expect(button('Удалить строку 2').disabled).toBe(true)
    expect(button('Удалить строку 2').dataset.tip).toBe('Строка на модерации: менять можно только строки на правке')

    // Среди отмеченных закрытая — «Удалить» в шапке тоже недоступна.
    for (const n of [2, 3]) await user.click(screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }))
    expect(button('Удалить').disabled).toBe(true)
    expect(button('Удалить').dataset.tip).toBe('Строка на модерации: менять можно только строки на правке')

    await user.click(button('Удалить строку 3'))
    const box = screen.getByRole('dialog')
    expect(box.textContent).toContain('вернуть её будет нельзя')
    await user.click(within(box).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(shownRows()).toEqual(['1', '2', '3']))
    expect(button('Отменить правку').disabled).toBe(true)
    await waitFor(() => expect(api.saveFile).toHaveBeenCalled(), { timeout: 3000 })
    expect(api.saveFile.mock.lastCall!.slice(4)).toEqual([[], [4]])
  })

  it('вопросы и замечания закрытых строк не в счёт: кнопка, столбцы, фильтр, F8, вкладка «Замечания»', async () => {
    const remarks = [{ rows: [3], field: 'brand', text: 'про закрытую' }, { rows: [4], field: 'brand', text: 'про открытую' }]
    const user = await open(client, sentFile(rows(), { check: checked({ remarks }) }))
    expect(button(/^Ответить на 2/)).toBeTruthy()
    expect([...document.querySelectorAll('.mk-col-ask')].map((one) => one.textContent)).toEqual(['1 вопрос', '1 вопрос'])
    expect(screen.getAllByText('В 1 строке в файле пусто')).toHaveLength(2)

    await user.click(screen.getByRole('tab', { name: /^Замечания/ }))
    expect(screen.getByText('про открытую')).toBeTruthy()
    expect(screen.queryByText('про закрытую')).toBeNull()

    fireEvent.keyDown(document.body, { key: 'F8' })
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('строка 4'))
    await user.keyboard('{Escape}')
    await user.click(await rowFilter(user, 'С вопросами'))
    expect(shownRows()).toEqual(['4'])
  })

  it('проверка и отправка: остались замечания только закрытых строк — отправить можно; после отправки файл перечитан, строка закрыта', async () => {
    const user = await open(client, sentFile([row(2, codes), ask(3, { locked: true }), row(4, { edit: 'open' })]))
    api.checkFile.mockResolvedValue(checked({ remarks: [{ rows: [3], field: 'brand', text: 'про закрытую' }] }))
    await user.click(button('Проверить'))
    const submit = await screen.findByRole('button', { name: 'Отправить на модерацию' })
    expect(api.checkFile).toHaveBeenCalledTimes(1)

    api.file.mockResolvedValue(sentFile([row(2, codes), ask(3, { locked: true }), row(4, { locked: true })]))
    await user.click(submit)
    await waitFor(() => expect(stage(3).textContent).toBe('На модерации'))
    expect(api.submitFile.mock.calls).toEqual([[12]])
    expect(api.file).toHaveBeenCalledTimes(2)
    noButton('Отправить на модерацию')
    noButton(/^Удалить строку/)
    expect(within(await openCell(user, 3, 'brand')).queryByRole('option')).toBeNull()
  })

  it('отправили, но файл не перечитался — просьба обновить страницу', async () => {
    const user = await open(client, sentFile([row(2, codes), row(4, { edit: 'open' })], { check: checked() }))
    api.file.mockRejectedValue(new Error('нет сети'))
    await user.click(button('Отправить на модерацию'))
    expect(await screen.findByText('Строки отправлены на модерацию, но заказ не загрузился: обновите страницу')).toBeTruthy()
  })
})

describe('удаление, которое не отменить: очищает и прежние правки в истории отмен', () => {
  // Правится строка 1, удаляется строка 3 (номер 4 в файле); обычная строка из файла — в MarkingPage.test.tsx.
  it.each<[string, User, MarkingRow[], Partial<MarkingFile>]>([
    ['клиент до отправки, добавленная строка', client, [row(2), row(3), row(4, { added: true })], { sent: false }],
    ['администратор, строка на правке у владельца', admin, [row(2), row(3), row(4, { edit: 'open' })], {}],
    ['ведущий импортёр, строка на правке у владельца', lead, [row(2), row(3), row(4, { edit: 'open' })], {}],
    ['владелец в режиме правки, другая открытая строка', client, [row(2, { edit: 'open' }), row(3, { locked: true }), row(4, { edit: 'open' })], {}],
  ])('%s', async (_, actor, rows, extra) => {
    api.file.mockResolvedValue(sentFile(rows, extra))
    const user = userEvent.setup()
    render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
    await screen.findByRole('grid')
    await user.click(within(await openCell(user, 1, 'brand')).getByRole('option', { name: 'Adidas' }))
    await waitFor(() => expect(button('Отменить правку').disabled).toBe(false))

    await user.click(button('Удалить строку 3'))
    const box = screen.getByRole('dialog', { name: 'Удалить строку 3?' })
    expect(box.textContent).toContain('Строка уйдёт из этого заказа, вернуть её будет нельзя.')
    expect(box.textContent).not.toContain('Ctrl+Z')
    await user.click(within(box).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(shownRows()).toEqual(['1', '2']))
    expect([button('Отменить правку').disabled, button('Вернуть правку').disabled]).toEqual([true, true])

    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(shownRows()).toEqual(['1', '2'])
    // Сама правка до удаления осталась и сохранена, удалённой строки в сохранении нет.
    await waitFor(() => expect(api.saveFile.mock.lastCall?.[5]).toEqual([4]), { timeout: 3000 })
    expect(api.saveFile.mock.lastCall![2].map((one) => [one.sourceRow, one.cells.brand.value])).toEqual([[2, 'Adidas'], [3, 'Nike']])
  })
})

describe('новые строки', () => {
  it.each(owners)('%s, заказ не отправлен: «+» добавляет строку сразу и переходит к ней', async (_, owner) => {
    const user = await open(owner, sentFile([row(2)], { sent: false }))
    api.addRow.mockResolvedValue(sentFile([row(2), ask(3, { added: true })], { sent: false }))
    await user.click(button('Добавить строку'))
    await waitFor(() => expect(shownRows()).toEqual(['1', '2']))
    expect(api.addRow.mock.calls).toEqual([[12]])
    expect(api.askRows).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement?.getAttribute('data-cell')).toBe('1|brand'))
    expect(tr(2).querySelector('td.mk-row-no')?.getAttribute('title')).toBe('Добавлена вручную')
  })

  it.each(staff)('%s: «+» добавляет строку сразу и в отправленном заказе', async (_, actor) => {
    const user = await open(actor, sentFile([row(2)]))
    api.addRow.mockResolvedValue(sentFile([row(2), ask(3, { added: true })]))
    await user.click(button('Добавить строку'))
    await waitFor(() => expect(shownRows()).toEqual(['1', '2']))
    expect(api.addRow.mock.calls).toEqual([[12]])
  })

  it('чужому импортёру «+» нет', async () => {
    await open({ ...lead, id: 11 }, sentFile([row(2)]))
    noButton('Добавить строку')
  })

  it('владелец отправленного заказа просит: число от 1 до 200, затем плашка с «Отменить просьбу», «+» недоступен', async () => {
    const user = await open(client, sentFile([row(2, codes)]))
    await user.click(button('Добавить строку'))
    const input = screen.getByLabelText('Сколько строк')
    expect(button('Попросить').disabled).toBe(true)
    for (const [text, disabled] of [['0', true], ['-1', true], ['1.5', true], ['201', true], ['1', false], ['200', false]] as const) {
      fireEvent.change(input, { target: { value: text } })
      expect([text, button('Попросить').disabled]).toEqual([text, disabled])
    }
    expect(api.askRows).not.toHaveBeenCalled()

    api.askRows.mockResolvedValue(sentFile([row(2, codes)], { rowsAsked: 3 }))
    await user.clear(input)
    await user.type(input, '3{Enter}')
    expect(await screen.findByText('Вы попросили добавить строк: 3. Ждём ответа импортёра')).toBeTruthy()
    expect(api.askRows.mock.calls).toEqual([[12, 3]])
    expect(api.addRow).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Сколько строк')).toBeNull()
    expect(button('Добавить строку').disabled).toBe(true)
    expect(button('Добавить строку').dataset.tip).toBe('Просьба уже отправлена')

    api.cancelRows.mockResolvedValue(sentFile([row(2, codes)]))
    await user.click(button('Отменить просьбу'))
    await waitFor(() => expect(screen.queryByText(/^Вы попросили добавить строк/)).toBeNull())
    expect(api.cancelRows.mock.calls).toEqual([[12]])
    expect(button('Добавить строку').disabled).toBe(false)
  })

  it('отказ виден владельцу с причиной; «Понятно» убирает его', async () => {
    const user = await open(client, sentFile([row(2, codes)], { rowsNote: 'сделайте новый заказ' }))
    expect(screen.getByText('Импортёр отказал добавить строки: сделайте новый заказ')).toBeTruthy()
    expect(button('Добавить строку').disabled).toBe(false)
    api.cancelRows.mockResolvedValue(sentFile([row(2, codes)]))
    await user.click(button('Понятно'))
    await waitFor(() => expect(screen.queryByText(/^Импортёр отказал добавить строки/)).toBeNull())
    expect(api.cancelRows.mock.calls).toEqual([[12]])
  })

  describe.each(staff)('на просьбу отвечает %s', (_, actor) => {
    const asked = () => sentFile([row(2, codes)], { rowsAsked: 2 })

    it('разрешить — пустые строки появились «На правке», плашки больше нет', async () => {
      const user = await open(actor, asked())
      expect(screen.getByText('Владелец заказа просит добавить строк: 2')).toBeTruthy()
      api.decideRows.mockResolvedValue(sentFile([row(2, codes), ask(3, { added: true, edit: 'open' }), ask(4, { added: true, edit: 'open' })]))
      await user.click(button('Разрешить'))
      await waitFor(() => expect(shownRows()).toEqual(['1', '2', '3']))
      expect(api.decideRows.mock.calls).toEqual([[12, true]])
      expect(stage(3).textContent).toBe('На правке')
      expect(screen.queryByText(/^Владелец заказа просит/)).toBeNull()
    })

    it('отказать — только с причиной', async () => {
      const user = await open(actor, asked())
      await user.click(button('Отказать'))
      const box = within(screen.getByRole('dialog', { name: 'Отказать в добавлении строк' }))
      expect(box.getByRole<HTMLButtonElement>('button', { name: 'Отказать' }).disabled).toBe(true)
      await user.type(box.getByLabelText('Причина'), 'сделайте новый заказ')
      api.decideRows.mockResolvedValue(sentFile([row(2, codes)], { rowsNote: 'сделайте новый заказ' }))
      await user.click(box.getByRole('button', { name: 'Отказать' }))
      await waitFor(() => expect(screen.queryByText(/^Владелец заказа просит/)).toBeNull())
      expect(api.decideRows.mock.calls).toEqual([[12, false, 'сделайте новый заказ']])
      // Сообщение об отказе — владельцу, не сотруднику.
      expect(screen.queryByText(/^Импортёр отказал/)).toBeNull()
    })
  })
})

describe('фото добавленной строки', () => {
  const input = (n = 2) => screen.getByLabelText<HTMLInputElement>(`Загрузить фото строки ${n}`)
  const picture = (name = 'фото.png', type = 'image/png', size?: number) => {
    const file = new File(['x'], name, { type })
    if (size !== undefined) Object.defineProperty(file, 'size', { value: size })
    return file
  }

  it('кнопка — только у добавленной строки, которую сейчас можно править', async () => {
    await open(client, sentFile([row(2, codes), row(3, { edit: 'open' }), row(4, { added: true, locked: true }), ask(5, { added: true, edit: 'open' })]))
    expect(screen.getAllByLabelText(/^(Загрузить|Заменить) фото строки/).map((one) => one.getAttribute('aria-label'))).toEqual(['Загрузить фото строки 4'])
    cleanup()
    // Ни одной открытой строки — только просмотр.
    await open(client, sentFile([row(2, codes), row(3, { added: true, locked: true })]))
    expect(screen.queryByLabelText(/^(Загрузить|Заменить) фото строки/)).toBeNull()
  })

  it('больше 10 МБ — сообщение, на сервер не уходит; ровно 10 МБ — уходит', async () => {
    await open(client, sentFile(withAdded()))
    fireEvent.change(input(), { target: { files: [picture('a.png', 'image/png', 10 * 1024 * 1024 + 1)] } })
    expect(await screen.findByText('Фото больше 10 МБ')).toBeTruthy()
    expect(api.uploadRowPhoto).not.toHaveBeenCalled()
    fireEvent.change(input(), { target: { files: [picture('b.png', 'image/png', 10 * 1024 * 1024)] } })
    await waitFor(() => expect(api.uploadRowPhoto).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('Фото больше 10 МБ')).toBeNull())
  })

  it('поле выбора принимает только JPG и PNG', async () => {
    const user = await open(client, sentFile(withAdded()))
    expect(input().accept).toBe('image/jpeg,image/png')
    await user.upload(input(), picture('фото.gif', 'image/gif'))
    expect(api.uploadRowPhoto).not.toHaveBeenCalled()
  })

  it('загружено — превью перечитано, кнопка «Заменить»', async () => {
    const user = await open(client, sentFile(withAdded()))
    api.photos.mockResolvedValue({ 3: 'data:image/png;base64,AA' })
    const photo = picture()
    await user.upload(input(), photo)
    expect(await screen.findByLabelText('Заменить фото строки 2')).toBeTruthy()
    expect(api.uploadRowPhoto.mock.calls).toEqual([[12, 3, photo]])
    expect(tr(2).querySelector('td.mk-photo img')?.getAttribute('src')).toBe('data:image/png;base64,AA')
  })

  it('заказ на доработке: новое фото снимает отклонение строки — статус приходит с сервера, несохранённая правка цела', async () => {
    const back = (extra: Partial<MarkingRow>) => sentFile([row(2), row(3, { added: true, ...extra })], { sent: false, returnedAt: '2026-12-21T10:00:00Z' })
    const user = await open(client, back({ stage: 'rejected', stageNote: 'плохое фото' }))
    expect(stage(2).textContent).toBe('Отклонена')
    // Ответ загрузки пустой: статусы строк — из файла, перечитанного после неё.
    api.file.mockResolvedValue(back({}))
    await user.upload(input(), picture())
    await waitFor(() => expect(stage(2).textContent).not.toBe('Отклонена'))
    expect(api.file).toHaveBeenCalledTimes(2)
  })

  it('сервер не принял — его текст, загрузить можно снова', async () => {
    const user = await open(client, sentFile(withAdded()))
    api.uploadRowPhoto.mockRejectedValue(new Error('Файл не похож на фото'))
    await user.upload(input(), picture())
    expect(await screen.findByText('Файл не похож на фото')).toBeTruthy()
    expect(input().disabled).toBe(false)
  })
})

describe.each(staff)('%s: строка на правке у владельца не мешает', (_, actor) => {
  // Строка 1 с кодами, 2 — на модерации, 3 — на правке у владельца, с вопросами.
  const rows = () => [row(2, codes), row(3), ask(4, { edit: 'open' })]

  it('её вопросов нет в кнопке, во вкладке, в столбцах и в фильтре; главная кнопка — «Проверить»', async () => {
    const user = await open(actor, sentFile(rows()))
    noButton(/^Ответить на/)
    expect(button('Проверить')).toBeTruthy()
    expect(screen.getByText('Вопросов нет')).toBeTruthy()
    expect(document.querySelector('.mk-col-ask')).toBeNull()
    expect(stage(3).textContent).toBe('На правке')
    fireEvent.keyDown(document.body, { key: 'F8' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await rowFilter(user, 'С вопросами')).textContent).toMatch(/0$/)
  })

  it('вопросы остальных строк в счёт', async () => {
    const user = await open(actor, sentFile([row(2, codes), ask(3), ask(4, { edit: 'open' })]))
    expect(button(/^Ответить на 2/)).toBeTruthy()
    expect(screen.getAllByText('В 1 строке в файле пусто')).toHaveLength(2)
    await user.click(await rowFilter(user, 'С вопросами'))
    expect(shownRows()).toEqual(['2'])
  })

  it('её замечания и пустое наименование не держат выдачу маркировок', async () => {
    const name = (value: string) => ({ name: { source: '', value, status: 'ok' as const } })
    const named = rows().map((one) => ({ ...one, cells: { ...one.cells, ...name(one.sourceRow === 4 ? '' : 'Кеды') } }))
    const base = sentFile(named, { check: checked({ remarks: [{ rows: [4], field: 'brand', text: 'про открытую владельцу' }] }) })
    await open(actor, { ...base, fields: [...base.fields, { key: 'name', title: 'Наименование' }] })
    noButton(/^(Поставить|Вписать) наименовани/)
    expect(button('Отправить на получение маркировки')).toBeTruthy()
    fireEvent.click(screen.queryByRole('tab', { name: /^Замечания/ }) ?? button(/^Показать панель: Замечания/))
    expect(screen.queryByText('про открытую владельцу')).toBeNull()
  })

  it('«Принять» общее замечание меняет только остальные строки', async () => {
    const remarks = [{ rows: [3, 4], field: 'brand', text: 'похоже на Adidas', suggestion: 'Adidas' }]
    const user = await open(actor, sentFile([row(2, codes), row(3), row(4, { edit: 'open' })], { check: checked({ remarks }) }))
    fireEvent.click(screen.queryByRole('tab', { name: /^Замечания/ }) ?? button(/^Показать панель: Замечания/))
    expect(screen.getByText('похоже на Adidas')).toBeTruthy()
    await user.click(button('Принять'))
    await waitFor(() => expect(api.saveFile).toHaveBeenCalled(), { timeout: 3000 })
    const [, , saved, , changed] = api.saveFile.mock.lastCall!
    expect(saved.map((one) => one.cells.brand.value)).toEqual(['Nike', 'Adidas', 'Nike'])
    expect(changed).toEqual([3])
  })

  it('«Заполнить по правилу» доступно, хотя у неё есть вопросы', async () => {
    await open(actor, sentFile(rows(), { rulesApplied: false, check: checked() }))
    expect(button('Заполнить по правилу').disabled).toBe(false)
  })

  it('осталась без кодов только она — выдавать нечего', async () => {
    await open(actor, sentFile([row(2, codes), row(4, { edit: 'open' })], { check: checked() }))
    noButton('Отправить на получение маркировки')
  })

  it('«Весь столбец» и «С таким текстом» её не задевают; ответ в неё саму — только в неё', async () => {
    const user = await open(actor, sentFile([ask(2), ask(3), row(4), ask(5, { edit: 'open' })]))
    const where = () => screen.queryAllByRole('radio', { name: /^(Эта ячейка|С таким текстом|Весь столбец)/ }).map((one) => one.textContent)
    await openCell(user, 1, 'brand')
    expect(where()).toEqual(['Эта ячейка', 'С таким текстом · 2', 'Весь столбец · 3'])
    await user.keyboard('{Escape}')
    await openCell(user, 4, 'brand')
    expect(where()).toEqual([])
  })
})

describe('добавленные строки во вкладке «Вопросы»', () => {
  it('каждая ячейка — своё решение «Строка N, добавлена вручную»; ответ — только в неё', async () => {
    const user = await open(client, sentFile([ask(2), ask(3), ask(4, { added: true }), ask(5, { added: true })], { sent: false }))
    // Марка и артикул: строки 1–2 — одним решением, 3 и 4 — каждая своим.
    expect(button(/^Ответить на 6/)).toBeTruthy()
    const panel = within(screen.getByRole('tabpanel', { name: 'Вопросы' }))
    expect(['В 2 строках в файле пусто', 'Строка 3, добавлена вручную', 'Строка 4, добавлена вручную'].map((text) => panel.getAllByText(text).length)).toEqual([2, 2, 2])

    await user.click(panel.getAllByText('Строка 3, добавлена вручную')[0])
    const box = screen.getByRole('dialog')
    expect(box.textContent).toContain('Добавлена вручную')
    expect(box.textContent).not.toContain('Из файла поставщика')
    await user.click(within(box).getByRole('option', { name: 'Adidas' }))
    await waitFor(() => expect(api.saveFile).toHaveBeenCalled(), { timeout: 3000 })
    expect(api.saveFile.mock.lastCall![4]).toEqual([4])
    expect(api.saveFile.mock.lastCall![2].map((one) => one.cells.brand.value)).toEqual(['', '', 'Adidas', ''])
    expect(button(/^Ответить на 5/)).toBeTruthy()
  })
})
