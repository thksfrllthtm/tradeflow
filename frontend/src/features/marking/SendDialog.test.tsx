// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SendDialog } from './SendDialog'
import { Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// Сеть подменена; itemState — настоящий. Остальное об окне — в тестах страницы (MarkingPage.test.tsx).
vi.mock('./shipmentsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { cargos: vi.fn(), send: vi.fn(), addItems: vi.fn(), byKey: vi.fn(), shipments: vi.fn(), fileShipments: vi.fn() },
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
  render(<SendDialog fileId={12} items={rows.map((sourceRow) => ({ index: sourceRow - 2, sourceRow, count: 3 }))} unapplied={0} shipped={0} acting={acting} bills={bills} onClose={() => {}} onSent={onSent} />)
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
