// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { User } from '@/shared/types/user'
import { MarkingStockPage } from './MarkingStockPage'
import { Shipment, StockRow, shipmentsApi } from './shipmentsApi'

// Сеть подменена (codesUrl — настоящий); шапка с курсами валют не нужна — заглушка.
vi.mock('./shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shipmentsApi')>()
  return { shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), cargos: vi.fn(), send: vi.fn(), shipments: vi.fn(), accept: vi.fn(), reject: vi.fn() } }
})
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const client: User = { id: 3, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }

const stock = vi.mocked(shipmentsApi.stock)
const cargos = vi.mocked(shipmentsApi.cargos)
const send = vi.mocked(shipmentsApi.send)
const shipments = vi.mocked(shipmentsApi.shipments)

const stockRow = (extra: Partial<StockRow> & Pick<StockRow, 'fileId' | 'sourceRow' | 'name' | 'stock'>): StockRow =>
  ({ fileName: 'заказ.xlsx', fileCreatedAt: '', article: '', sizes: '', sent: 0, accepted: 0, ...extra })
// Две строки с кодами и одна пустая (всё ушло карго).
const rows = (): StockRow[] => [
  stockRow({ fileId: 1, sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', stock: 500, sent: 200, accepted: 100 }),
  stockRow({ fileId: 2, sourceRow: 3, name: 'Сапоги', article: 'BT-1', fileName: 'обувь.xlsx', stock: 300 }),
  stockRow({ fileId: 2, sourceRow: 4, name: 'Тапочки', article: 'SL-9', fileName: 'обувь.xlsx', stock: 0, sent: 50, accepted: 250 }),
]
const shipment = (id: number, status: Shipment['status'], cargoName: string, note = ''): Shipment => ({
  id, status, note, clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName, codeCount: 100, createdAt: '2026-12-14T10:00:00Z', decidedAt: null,
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: `Позиция ${id}`, article: '', sizes: '', count: 100 }],
})

beforeEach(() => {
  vi.resetAllMocks()
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue([])
  cargos.mockResolvedValue([{ id: 7, name: 'Карго Алматы' }, { id: 8, name: 'Карго Урумчи' }])
  send.mockResolvedValue(shipment(1, 'sent', 'Карго Алматы'))
})
afterEach(cleanup)

async function openStock() {
  const actor = userEvent.setup()
  render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)
  await screen.findByText('Кроссовки')
  return actor
}

const checkbox = (name: string) => screen.getByRole('checkbox', { name: `Выбрать «${name}»` }) as HTMLInputElement
const count = (name: string) => screen.getByRole('spinbutton', { name: `Сколько кодов «${name}» отправить` }) as HTMLInputElement
const stockRowOf = (name: string) => checkbox(name).closest('tr') as HTMLTableRowElement
const counters = (name: string) => [...stockRowOf(name).querySelectorAll('td.c-num')].map((td) => td.textContent)
const sendAll = () => screen.getByRole('button', { name: 'Отправить всё' }) as HTMLButtonElement
const sendPicked = () => screen.getByRole('button', { name: 'Отправить выбранное' }) as HTMLButtonElement
const pickCargo = (actor: ReturnType<typeof userEvent.setup>, name: string) => actor.selectOptions(screen.getByRole('combobox', { name: 'Карго' }), name)
// Названия товаров в таблице склада (первая таблица страницы).
const stockNames = () => [...document.querySelectorAll('table')[0].querySelectorAll('tbody tr')].map((tr) => tr.querySelector('.mks-name')?.textContent ?? tr.textContent)

describe('MarkingStockPage', () => {
  describe('склад', () => {
    it('строки: товар с артикулом и размерами, заказ, на складе / отправлено / у карго', async () => {
      await openStock()

      expect(stockNames()).toEqual(['Кроссовки', 'Сапоги', 'Тапочки'])
      expect(within(stockRowOf('Кроссовки')).getByText('NB-574 · 36-41')).toBeTruthy()
      expect(within(stockRowOf('Сапоги')).getByText('обувь.xlsx')).toBeTruthy()
      expect(counters('Кроссовки')).toEqual(['500', '200', '100'])
      expect(counters('Сапоги')).toEqual(['300', '0', '0'])
      expect(counters('Тапочки')).toEqual(['0', '50', '250'])
      expect(screen.getByRole('combobox', { name: 'Карго' }).textContent).toBe('Выберите каргоКарго АлматыКарго Урумчи')
    })

    it('пустой склад — «На складе пока нет маркировок», без таблицы и кнопок отправки', async () => {
      stock.mockResolvedValue([])
      render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)

      expect(await screen.findByText('На складе пока нет маркировок')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Отправить всё' })).toBeNull()
      expect(screen.queryByRole('checkbox')).toBeNull()
    })

    it('ошибка загрузки — сообщение под шапкой, а не «пустой склад»', async () => {
      stock.mockRejectedValue(new Error('сеть недоступна'))
      render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByText('На складе пока нет маркировок')).toBeNull()
    })

    it('поиск по наименованию и артикулу без учёта регистра; ничего не нашлось — сообщение', async () => {
      const actor = await openStock()
      const search = screen.getByRole('searchbox', { name: 'Поиск по складу' })

      await actor.type(search, 'САПОГ')
      expect(stockNames()).toEqual(['Сапоги'])

      await actor.clear(search)
      await actor.type(search, 'nb-5')
      expect(stockNames()).toEqual(['Кроссовки'])

      await actor.clear(search)
      await actor.type(search, 'валенки')
      expect(stockNames()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
    })
  })

  describe('выбор строк', () => {
    it('без выбранного карго обе кнопки неактивны, даже с выбранной строкой; карго выбран — активны', async () => {
      const actor = await openStock()

      expect([sendAll().disabled, sendPicked().disabled]).toEqual([true, true])
      await actor.click(checkbox('Кроссовки'))
      expect([sendAll().disabled, sendPicked().disabled]).toEqual([true, true])

      await pickCargo(actor, 'Карго Алматы')
      expect([sendAll().disabled, sendPicked().disabled]).toEqual([false, false])
    })

    it('карго выбран, строки не выбраны — «Отправить выбранное» неактивна, «Отправить всё» активна', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')

      expect([sendAll().disabled, sendPicked().disabled]).toEqual([false, true])
    })

    it('галочка ставит количество равным остатку и открывает поле; снятая — поле пустое и закрыто', async () => {
      const actor = await openStock()
      expect([count('Кроссовки').value, count('Кроссовки').disabled]).toEqual(['', true])

      await actor.click(checkbox('Кроссовки'))
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value, count('Кроссовки').disabled]).toEqual([true, '500', false])

      await actor.click(checkbox('Кроссовки'))
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value, count('Кроссовки').disabled]).toEqual([false, '', true])
    })

    it.each(['0', '501', '', '2.5', '-1'])('количество «%s» вне 1..остаток — поле помечено, «Отправить выбранное» неактивна', async (value) => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      fireEvent.change(count('Кроссовки'), { target: { value } })

      expect(count('Кроссовки').getAttribute('aria-invalid')).toBe('true')
      expect(sendPicked().disabled).toBe(true)
      // «Отправить всё» от выбора не зависит.
      expect(sendAll().disabled).toBe(false)
    })

    it('количество в пределах (1 и весь остаток) — годится', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      for (const value of ['1', '500']) {
        fireEvent.change(count('Кроссовки'), { target: { value } })
        expect(count('Кроссовки').getAttribute('aria-invalid')).toBeNull()
        expect(sendPicked().disabled).toBe(false)
      }
    })

    it('одна неверная строка среди верных блокирует отправку выбранного', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      await actor.click(checkbox('Сапоги'))

      fireEvent.change(count('Сапоги'), { target: { value: '301' } })

      expect(sendPicked().disabled).toBe(true)
    })

    it('без наименования подписи галочки и количества — по артикулу, без артикула — «строка N»; в таблице «—»', async () => {
      stock.mockResolvedValue([...rows(), stockRow({ fileId: 3, sourceRow: 7, name: '', article: 'AR-7', stock: 10 }), stockRow({ fileId: 3, sourceRow: 8, name: '', stock: 10 })])
      await openStock()

      expect([checkbox('AR-7'), count('AR-7'), checkbox('строка 8'), count('строка 8')].every(Boolean)).toBe(true)
      expect(stockNames().slice(3)).toEqual(['—', '—'])
    })

    it('строку с остатком 0 выбрать нельзя', async () => {
      const actor = await openStock()

      expect(checkbox('Тапочки').disabled).toBe(true)
      await actor.click(checkbox('Тапочки'))
      expect([checkbox('Тапочки').checked, count('Тапочки').disabled]).toEqual([false, true])
    })
  })

  describe('отправка', () => {
    it('«Отправить выбранное» → подтверждение с числом кодов и карго → именно выбранные строки с введённым количеством', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Урумчи')
      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '301' } })
      await actor.click(checkbox('Сапоги'))

      await actor.click(sendPicked())

      const dialog = within(screen.getByRole('dialog', { name: 'Отправить 601 код из 2 строк карго Карго Урумчи?' }))
      expect(send).not.toHaveBeenCalled()
      await actor.click(dialog.getByRole('button', { name: 'Отправить' }))

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(8, [{ fileId: 1, sourceRow: 5, count: 301 }, { fileId: 2, sourceRow: 3, count: 300 }])
    })

    it('«Отмена» в подтверждении — ничего не отправлено, выбор остался', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' }))

      expect(send).not.toHaveBeenCalled()
      expect(count('Кроссовки').value).toBe('500')
    })

    it('«Отправить всё» — все строки с остатком больше 0 целиком, выбор не важен', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Сапоги'))
      fireEvent.change(count('Сапоги'), { target: { value: '10' } })

      await actor.click(sendAll())
      await actor.click(within(screen.getByRole('dialog', { name: 'Отправить 800 кодов из 2 строк карго Карго Алматы?' })).getByRole('button', { name: 'Отправить' }))

      expect(send).toHaveBeenCalledWith(7, [{ fileId: 1, sourceRow: 5, count: 500 }, { fileId: 2, sourceRow: 3, count: 300 }])
    })

    it('выбор переживает поиск — подтверждение называет и скрытые поиском строки: «из 1 строки», «из 2 строк»', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog', { name: 'Отправить 500 кодов из 1 строки карго Карго Алматы?' })).getByRole('button', { name: 'Отмена' }))

      await actor.type(screen.getByRole('searchbox', { name: 'Поиск по складу' }), 'сапог')
      await actor.click(checkbox('Сапоги'))
      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog', { name: 'Отправить 800 кодов из 2 строк карго Карго Алматы?' })).getByRole('button', { name: 'Отправить' }))

      expect(send).toHaveBeenCalledWith(7, [{ fileId: 1, sourceRow: 5, count: 500 }, { fileId: 2, sourceRow: 3, count: 300 }])
    })

    it('после успеха склад и передачи перечитаны, выбор сброшен', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '300' } })
      stock.mockResolvedValue(rows().map((row) => row.sourceRow === 5 ? { ...row, stock: 200, sent: 500 } : row))
      shipments.mockResolvedValue([shipment(1, 'sent', 'Карго Алматы')])

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отправить' }))

      expect(await screen.findByText('Ждёт приёмки')).toBeTruthy()
      expect(stock).toHaveBeenCalledTimes(2)
      expect(shipments).toHaveBeenCalledTimes(2)
      expect(counters('Кроссовки')).toEqual(['200', '500', '100'])
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([false, ''])
      expect(sendPicked().disabled).toBe(true)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('409 — сообщение сервера, склад перечитан, выбор сброшен', async () => {
      send.mockRejectedValue(Object.assign(new Error('На складе меньше кодов, чем вы отправляете'), { status: 409 }))
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      stock.mockResolvedValue(rows().map((row) => row.sourceRow === 5 ? { ...row, stock: 100 } : row))

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отправить' }))

      expect((await screen.findByRole('alert')).textContent).toContain('На складе меньше кодов, чем вы отправляете')
      expect(stock).toHaveBeenCalledTimes(2)
      expect(counters('Кроссовки')[0]).toBe('100')
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([false, ''])
    })

    it('400 — сообщение сервера, выбор остался', async () => {
      send.mockRejectedValue(Object.assign(new Error('Неверное количество'), { status: 400 }))
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отправить' }))

      expect((await screen.findByRole('alert')).textContent).toContain('Неверное количество')
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([true, '500'])
    })
  })

  describe('передачи клиента', () => {
    it('статусы «Ждёт приёмки» / «Принято» / «Отклонено» с причиной; столбец «Карго»; ни «Принять», ни «Отклонить», ни скачивания', async () => {
      shipments.mockResolvedValue([shipment(3, 'sent', 'Карго Алматы'), shipment(2, 'accepted', 'Карго Урумчи'), shipment(1, 'rejected', 'Карго Алматы', 'Не тот товар')])
      await openStock()

      const table = document.querySelectorAll('table')[1] as HTMLTableElement
      expect(within(table).getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['Дата', 'Карго', 'Кодов', 'Состав', 'Статус'])
      const states = [...table.querySelectorAll('tbody td.mks-state-col')].map((cell) => [cell.querySelector('.badge')?.textContent, cell.textContent])
      expect(states).toEqual([['Ждёт приёмки', 'Ждёт приёмки'], ['Принято', 'Принято'], ['Отклонено', 'ОтклоненоПричина: Не тот товар']])
      expect([...table.querySelectorAll('tbody td.mks-who-col')].map((cell) => cell.textContent)).toEqual(['Карго Алматы', 'Карго Урумчи', 'Карго Алматы'])
      expect(screen.queryByRole('button', { name: 'Принять' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Отклонить' })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Скачать коды' })).toBeNull()
    })

    it('передач нет — «Передач пока нет»', async () => {
      await openStock()

      expect(screen.getByText('Передач пока нет')).toBeTruthy()
    })
  })
})
