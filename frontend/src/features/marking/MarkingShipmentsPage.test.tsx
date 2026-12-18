// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { MarkingShipmentsPage } from './MarkingShipmentsPage'
import { Shipment, shipmentsApi } from './shipmentsApi'

// Сеть подменена (codesUrl — настоящий); шапка с курсами валют не нужна — заглушка.
vi.mock('./shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shipmentsApi')>()
  return { ...actual, shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), cargos: vi.fn(), send: vi.fn(), shipments: vi.fn(), accept: vi.fn(), reject: vi.fn() } }
})
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const cargo: User = { id: 7, name: 'Карго Алматы', email: 'cargo@example.com', role: 'cargo' }

const shipments = vi.mocked(shipmentsApi.shipments)
const accept = vi.mocked(shipmentsApi.accept)
const reject = vi.mocked(shipmentsApi.reject)

const shipment = (id: number, status: Shipment['status'], clientName: string, note = ''): Shipment => ({
  id, status, note, clientId: id + 100, clientName, cargoId: 7, cargoName: 'Карго Алматы', codeCount: 800, createdAt: '2026-12-14T10:00:00Z', decidedAt: null, rejectedBySystem: false, cargoDeleted: false,
  items: [
    { fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: 'Кроссовки', article: 'NB-574', sizes: '36-41', count: 500 },
    { fileId: 2, fileName: 'обувь.xlsx', sourceRow: 3, name: 'Сапоги', article: '', sizes: '', count: 300 },
  ],
})
// Новые сверху: ждёт приёмки, принята, отклонена.
const list = (): Shipment[] => [shipment(3, 'sent', 'ИП Сёмин'), shipment(2, 'accepted', 'ТОО Альфа'), shipment(1, 'rejected', 'ИП Ким', 'Коды не те')]

beforeEach(() => {
  vi.resetAllMocks()
  shipments.mockResolvedValue(list())
  accept.mockResolvedValue({ ...list()[0], status: 'accepted' })
  reject.mockResolvedValue({ ...list()[0], status: 'rejected' })
})
afterEach(cleanup)

async function openShipments() {
  const actor = userEvent.setup()
  render(<MarkingShipmentsPage user={cargo} onLogout={() => undefined} />)
  await screen.findByText('ИП Сёмин')
  return actor
}

const row = (client: string) => screen.getByText(client).closest('tr') as HTMLTableRowElement
const badge = (client: string) => row(client).querySelector('td.mks-state-col .badge')?.textContent

describe('MarkingShipmentsPage', () => {
  it('пока список грузится — «Загружаем…»', () => {
    shipments.mockReturnValue(new Promise(() => undefined))

    render(<MarkingShipmentsPage user={cargo} onLogout={() => undefined} />)

    expect(screen.getByText('Загружаем…')).toBeTruthy()
  })

  it('пусто — «Передач пока нет»', async () => {
    shipments.mockResolvedValue([])

    render(<MarkingShipmentsPage user={cargo} onLogout={() => undefined} />)

    expect(await screen.findByText('Передач пока нет')).toBeTruthy()
  })

  it('ошибка загрузки — сообщение под шапкой', async () => {
    shipments.mockRejectedValue(new Error('сеть недоступна'))

    render(<MarkingShipmentsPage user={cargo} onLogout={() => undefined} />)

    expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
  })

  it('столбец «От кого» с клиентом, число кодов и состав с количеством по строкам', async () => {
    await openShipments()

    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['Дата', 'От кого', 'Кодов', 'Состав', 'Статус', ''])
    expect(row('ИП Сёмин').querySelector('td.c-num')?.textContent).toBe('800')
    expect([...row('ИП Сёмин').querySelectorAll('ul.mks-items li')].map((item) => item.textContent)).toEqual(['Кроссовки · NB-574 · 36-41500', 'Сапоги300'])
  })

  it('sent — «Принять» и «Отклонить»; accepted — «Скачать коды» по адресу передачи; rejected — причина и никаких действий', async () => {
    await openShipments()

    expect(badge('ИП Сёмин')).toBe('Ждёт приёмки')
    const buttons = within(row('ИП Сёмин')).getAllByRole('button')
    expect(buttons).toEqual([within(row('ИП Сёмин')).getByRole('button', { name: 'Принять' }), within(row('ИП Сёмин')).getByRole('button', { name: 'Отклонить' })])
    expect(within(row('ИП Сёмин')).queryByRole('link', { name: 'Скачать коды' })).toBeNull()

    expect(badge('ТОО Альфа')).toBe('Принято')
    const download = within(row('ТОО Альфа')).getByRole('link', { name: 'Скачать коды' })
    expect(download.getAttribute('href')).toBe('/api/marking/shipments/2/codes')
    expect(download.hasAttribute('download')).toBe(true)
    expect(within(row('ТОО Альфа')).queryByRole('button')).toBeNull()

    expect(badge('ИП Ким')).toBe('Отклонено')
    expect(within(row('ИП Ким')).getByText('Причина: Коды не те')).toBeTruthy()
    expect(within(row('ИП Ким')).queryByRole('button')).toBeNull()
    expect(within(row('ИП Ким')).queryByRole('link', { name: 'Скачать коды' })).toBeNull()
  })

  it('приёмка по строкам: часть решена — «Принимается N/M», «Принять», «Отклонить» и коды принятой строки; принята с отказом строки — «Принято частично»', async () => {
    const [sent, accepted] = list()
    shipments.mockResolvedValue([
      { ...sent, items: [{ ...sent.items[0], status: 'accepted', note: '', decidedAt: '2026-12-15T08:00:00Z' }, { ...sent.items[1], status: 'sent', note: '', decidedAt: null }] },
      { ...accepted, items: [{ ...accepted.items[0], status: 'accepted' }, { ...accepted.items[1], status: 'rejected', note: 'Брак' }] },
      { ...sent, id: 1, clientName: 'ИП Ким', items: [{ ...sent.items[0], status: 'rejected', note: 'Брак' }, { ...sent.items[1], status: 'sent' }] },
    ])
    await openShipments()

    expect(badge('ИП Сёмин')).toBe('Принимается 1/2')
    expect(within(row('ИП Сёмин')).getAllByRole('button')).toEqual([within(row('ИП Сёмин')).getByRole('button', { name: 'Принять' }), within(row('ИП Сёмин')).getByRole('button', { name: 'Отклонить' })])
    expect(within(row('ИП Сёмин')).getByRole('link', { name: 'Скачать коды' }).getAttribute('href')).toBe('/api/marking/shipments/3/codes')

    expect(badge('ТОО Альфа')).toBe('Принято частично')
    expect(within(row('ТОО Альфа')).queryByRole('button')).toBeNull()
    expect(within(row('ТОО Альфа')).getByRole('link', { name: 'Скачать коды' })).toBeTruthy()

    // Принятых строк нет — кодов нет, решать остальное можно.
    expect(badge('ИП Ким')).toBe('Принимается 1/2')
    expect(within(row('ИП Ким')).getAllByRole('button')).toHaveLength(2)
    expect(within(row('ИП Ким')).queryByRole('link', { name: 'Скачать коды' })).toBeNull()
  })

  it('пустой статус строк (передачи без приёмки по строкам) — как у передачи: «Ждёт приёмки»', async () => {
    const [sent] = list()
    shipments.mockResolvedValue([{ ...sent, items: sent.items.map((item) => ({ ...item, status: '' as const, note: '', decidedAt: null })) }])
    await openShipments()

    expect(badge('ИП Сёмин')).toBe('Ждёт приёмки')
    expect(within(row('ИП Сёмин')).queryByRole('link', { name: 'Скачать коды' })).toBeNull()
  })

  it('«Скачать накладную» — у каждой передачи (sent, accepted, rejected) по адресу накладной', async () => {
    await openShipments()

    for (const [client, id] of [['ИП Сёмин', 3], ['ТОО Альфа', 2], ['ИП Ким', 1]] as const) {
      const waybill = within(row(client)).getByRole('link', { name: 'Скачать накладную' })
      expect(waybill.getAttribute('href')).toBe(`/api/marking/shipments/${id}/waybill.xlsx`)
      expect(waybill.hasAttribute('download')).toBe(true)
    }
  })

  it('«Принять» — accept по id, на время запроса кнопки недоступны, после — список перечитан', async () => {
    let finish: () => void = () => undefined
    accept.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ ...list()[0], status: 'accepted' }) }))
    const actor = await openShipments()
    shipments.mockResolvedValue(list().map((item) => item.id === 3 ? { ...item, status: 'accepted' } : item))

    await actor.click(within(row('ИП Сёмин')).getByRole('button', { name: 'Принять' }))

    expect(accept).toHaveBeenCalledWith(3)
    expect(within(row('ИП Сёмин')).getByRole('button', { name: 'Принять' }).getAttribute('aria-busy')).toBe('true')
    expect((within(row('ИП Сёмин')).getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => finish())

    expect(shipments).toHaveBeenCalledTimes(2)
    expect(badge('ИП Сёмин')).toBe('Принято')
    expect(within(row('ИП Сёмин')).getByRole('link', { name: 'Скачать коды' }).getAttribute('href')).toBe('/api/marking/shipments/3/codes')
  })

  it('ошибка «Принять» (уже решена, 409) — сообщение сервера и список перечитан', async () => {
    accept.mockRejectedValue(Object.assign(new Error('Передача уже решена'), { status: 409 }))
    const actor = await openShipments()

    await actor.click(within(row('ИП Сёмин')).getByRole('button', { name: 'Принять' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Передача уже решена')
    expect(shipments).toHaveBeenCalledTimes(2)
  })

  it('«Отклонить» — окно с причиной: без причины (и из одних пробелов) отклонить нельзя; с причиной — reject и список перечитан', async () => {
    const actor = await openShipments()
    shipments.mockResolvedValue(list().map((item) => item.id === 3 ? { ...item, status: 'rejected', note: 'Не тот клиент' } : item))

    await actor.click(within(row('ИП Сёмин')).getByRole('button', { name: 'Отклонить' }))

    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    const submit = dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), '   ')
    expect(submit.disabled).toBe(true)
    expect(reject).not.toHaveBeenCalled()

    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот клиент ')
    await actor.click(submit)

    expect(reject).toHaveBeenCalledWith(3, 'Не тот клиент')
    expect(screen.queryByRole('dialog')).toBeNull()
    await vi.waitFor(() => expect(shipments).toHaveBeenCalledTimes(2))
    expect(await within(row('ИП Сёмин')).findByText('Причина: Не тот клиент')).toBeTruthy()
    expect(accept).not.toHaveBeenCalled()
  })

  it('«Отмена» в окне отказа — ничего не отклонено', async () => {
    const actor = await openShipments()

    await actor.click(within(row('ИП Сёмин')).getByRole('button', { name: 'Отклонить' }))
    await actor.click(within(screen.getByRole('dialog', { name: 'Отклонить передачу' })).getByRole('button', { name: 'Отмена' }))

    expect(reject).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(shipments).toHaveBeenCalledTimes(1)
  })
})
