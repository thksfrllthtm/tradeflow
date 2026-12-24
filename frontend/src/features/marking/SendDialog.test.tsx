// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SendDialog } from './SendDialog'
import { Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// Сеть подменена; itemState — настоящий. Остальное об окне — в тестах страницы (MarkingPage.test.tsx).
vi.mock('./shipmentsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { cargos: vi.fn(), send: vi.fn(), sendDirect: vi.fn(), addItems: vi.fn(), byKey: vi.fn(), shipments: vi.fn(), fileShipments: vi.fn() },
}))
const api = vi.mocked(shipmentsApi)

const item = (sourceRow: number, status: ShipmentItem['status'], extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId: 12, fileName: 'заказ.xlsx', sourceRow, name: 'Кеды', article: '', sizes: '', count: 2, status, ...extra })
const bill = (id: number, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status: 'sent', note: '', clientId: 9, clientName: 'Клиент', cargoId: 4, cargoName: 'Карго Восток', codeCount: 2,
  createdAt: '2026-12-15T10:00:00Z', decidedAt: null, items, rejectedBySystem: false, cargoDeleted: false, ...extra,
})
const onSent = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  api.cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
})
afterEach(cleanup)

// Окно отправки строк rows (номера строк файла, по 3 кода) заказа 12 с выбранной логистикой 4.
async function open(bills: Shipment[], rows = [2], acting = false) {
  const user = userEvent.setup()
  render(<SendDialog fileId={12} items={rows.map((sourceRow) => ({ index: sourceRow - 2, sourceRow, count: 3 }))} acting={acting} bills={bills} onClose={() => {}} onSent={onSent} />)
  await user.click(await screen.findByRole('radio', { name: 'Карго Восток' }))
  return user
}
// Номера накладных, куда можно дослать; выбора накладной нет — null.
const offered = () => {
  const group = screen.queryByRole('radiogroup', { name: 'Накладная' })
  return group && within(group).getAllByRole('radio').slice(1).map((radio) => Number(radio.closest('label')?.textContent?.match(/№ (\d+)/)?.[1]))
}

describe('SendDialog: в какую накладную дослать', () => {
  it.each<[string, Shipment, number[], number[] | null]>([
    ['строка ещё ждёт', bill(1, [item(2, 'sent')]), [2], [1]],
    ['строку уже приняли', bill(1, [item(2, 'accepted'), item(3, 'sent')]), [2], null],
    ['строку уже отклонили', bill(1, [item(2, 'rejected'), item(3, 'sent')]), [2], null],
    ['решили другую строку', bill(1, [item(3, 'accepted'), item(4, 'sent')]), [2], [1]],
    ['решили одну из отправляемых', bill(1, [item(2, 'sent'), item(3, 'accepted')]), [2, 3], null],
    ['решили строку с тем же номером в другом заказе', bill(1, [item(2, 'accepted', { fileId: 20 }), item(3, 'sent')]), [2], [1]],
    ['накладная решена целиком', bill(1, [item(3, 'accepted')], { status: 'accepted' }), [2], null],
    ['накладная другой логистики', bill(1, [item(3, 'sent')], { cargoId: 5 }), [2], null],
    ['логистика удалена', bill(1, [item(3, 'sent')], { cargoDeleted: true }), [2], null],
  ])('%s', async (_, one, rows, expected) => {
    await open([one], rows)
    expect(offered()).toEqual(expected)
  })

  it('из нескольких накладных — только подходящие; коды уходят в выбранную', async () => {
    api.addItems.mockResolvedValue({} as Shipment)
    const user = await open([bill(3, [item(2, 'accepted'), item(4, 'sent')]), bill(2, [item(3, 'sent')]), bill(1, [item(2, 'sent')])])
    expect(offered()).toEqual([2, 1])
    await user.click(screen.getByRole('radio', { name: /^Накладная № 2 / }))
    await user.click(screen.getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(api.addItems.mock.calls).toEqual([[2, [{ fileId: 12, sourceRow: 2, count: 3 }]]])
    expect(api.send).not.toHaveBeenCalled()
  })

  it('сотрудник за клиента: ответ на досылку потерян — накладная ищется среди передач заказа, коды в ней — успех', async () => {
    api.addItems.mockRejectedValue(new TypeError('Failed to fetch'))
    api.fileShipments.mockResolvedValue([bill(1, [item(2, 'sent', { count: 5 })])])
    const user = await open([bill(1, [item(2, 'sent')])], [2], true)
    await user.click(screen.getByRole('radio', { name: /^Накладная № 1 / }))
    await user.click(screen.getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(api.fileShipments).toHaveBeenCalledWith(12)
    expect(api.shipments).not.toHaveBeenCalled()
  })
})

describe('SendDialog: что отправится, а что нет', () => {
  const show = async (props: Partial<Parameters<typeof SendDialog>[0]>) => {
    const { container } = render(<SendDialog fileId={12} items={[]} onClose={() => {}} onSent={onSent} {...props} />)
    await screen.findByRole('radiogroup', { name: 'Кому' })
    return [...container.ownerDocument.querySelectorAll('.mk-send > p, .mk-send > div:not([role]) > p')].map((line) => line.textContent)
  }
  const rows = (indexes: number[]) => indexes.map((index) => ({ index, sourceRow: index + 10, count: 3 }))

  it.each<[string, Partial<Parameters<typeof SendDialog>[0]>, string[]]>([
    ['одна строка — только итог', { items: rows([1]) }, ['Отправится строка 2 (3 кода)']],
    ['по одной невошедшей', { items: rows([1]), shipped: [0], unapplied: [2] }, ['Отправится строка 2 (3 кода)', 'Строка 1 уже отправлена', 'Строка 3: сначала отметьте «Коды нанесены»']],
    ['много строк — диапазонами, порядок по «№»', { items: rows([4, 0, 3]), shipped: [5, 6, 8], unapplied: [1, 2] },
      ['Отправятся строки 1, 4–5 (9 кодов)', 'Строки 6–7, 9 уже отправлены', 'Строки 2–3: сначала отметьте «Коды нанесены»']],
    ['номера не известны — количеством', { items: rows([0, 1]).map(({ sourceRow, count }) => ({ sourceRow, count })) }, ['Отправятся 2 строки (6 кодов)']],
  ])('%s', async (_, props, lines) => {
    expect(await show(props)).toEqual(lines)
  })
})

describe('SendDialog: импортёр — логистике или сразу в свою приёмку', () => {
  const NONE = /^Себе, без логистики/
  const openDirect = async (choice: string | RegExp) => {
    const user = userEvent.setup()
    render(<SendDialog fileId={12} items={[{ index: 0, sourceRow: 2, count: 3 }]} acting direct bills={[bill(1, [item(3, 'sent')])]} onClose={() => {}} onSent={onSent} />)
    await user.click(await screen.findByRole('radio', { name: choice }))
    return user
  }
  const submit = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Отправить' }))

  it('без логистики — sendDirect, накладную выбирать не из чего', async () => {
    api.sendDirect.mockResolvedValue({} as Shipment)
    const user = await openDirect(NONE)
    expect(screen.getByRole('dialog', { name: 'Отправить коды' })).toBeTruthy()
    expect(within(screen.getByRole('radiogroup', { name: 'Кому' })).getAllByRole('radio').map((radio) => radio.closest('label')?.textContent))
      .toEqual(['Карго Восток', 'Себе, без логистикиТовар сразу будет принят у вас'])
    expect(screen.getByText('или')).toBeTruthy()
    expect(offered()).toBeNull()
    await submit(user)
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(api.sendDirect.mock.calls).toEqual([[[{ fileId: 12, sourceRow: 2, count: 3 }], expect.any(String)]])
    expect(api.send).not.toHaveBeenCalled()
  })

  it('логистике — обычная отправка', async () => {
    api.send.mockResolvedValue({} as Shipment)
    await submit(await openDirect('Карго Восток'))
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(api.send.mock.calls[0][0]).toBe(4)
    expect(api.sendDirect).not.toHaveBeenCalled()
  })

  it('логистики нет — без неё отправить можно; ответ потерян, но накладная создана — успех', async () => {
    api.cargos.mockResolvedValue([])
    api.sendDirect.mockRejectedValue(new TypeError('Failed to fetch'))
    api.byKey.mockResolvedValue({} as Shipment)
    const user = await openDirect(NONE)
    expect(screen.queryByText('или')).toBeNull()
    await submit(user)
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(api.byKey).toHaveBeenCalledWith(api.sendDirect.mock.calls[0][1], 12)
  })
})
