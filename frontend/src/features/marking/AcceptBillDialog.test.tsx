// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcceptBillDialog } from './AcceptBillDialog'
import { RowBoxes, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// Сеть подменена; itemState — настоящий.
vi.mock('./shipmentsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { accept: vi.fn(), reject: vi.fn(), boxes: vi.fn(), shipments: vi.fn() },
}))
const accept = vi.mocked(shipmentsApi.accept)
const reject = vi.mocked(shipmentsApi.reject)
const boxes = vi.mocked(shipmentsApi.boxes)
const shipments = vi.mocked(shipmentsApi.shipments)

const item = (sourceRow: number, count: number, name: string, status: ShipmentItem['status'] = 'sent'): ShipmentItem =>
  ({ fileId: 12, fileName: 'заказ.xlsx', sourceRow, name, article: '', sizes: '', count, status, note: '', decidedAt: null, bySystem: false })
const bill = (id: number, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status: 'sent', note: '', clientId: 9, clientName: 'Клиент', cargoId: 11, cargoName: 'Карго', codeCount: 0,
  createdAt: '2026-12-15T10:00:00Z', decidedAt: null, items, rejectedBySystem: false, cargoDeleted: false, ...extra,
})
const row = (sourceRow: number, ...codes: string[]): RowBoxes => ({ fileId: 12, sourceRow, boxes: codes.map((code) => ({ code, count: 1 })) })

// Накладная 5: кеды — две коробки, сапоги — две, туфли — одна.
const five = bill(5, [item(2, 2, 'Кеды'), item(3, 2, 'Сапоги'), item(4, 1, 'Туфли')])
const fiveBoxes = [row(2, 'K-1', 'K-2'), row(3, 'S-1', 'S-2'), row(4, 'T-1')]

const onDone = vi.fn<(bill: Shipment, result: 'accepted' | 'rejected') => void>()
const onClose = vi.fn<(error?: string) => void>()
// Что сервер отдаст родителю после решения (и после ошибки); null — перечитать не удалось, накладные прежние.
let reread: Shipment[] | null

beforeEach(() => {
  vi.resetAllMocks()
  reread = null
  accept.mockResolvedValue({} as Shipment)
  reject.mockResolvedValue({} as Shipment)
  boxes.mockResolvedValue(fiveBoxes)
  shipments.mockResolvedValue([five])
})
afterEach(cleanup)

const billDialog = (id = 5) => screen.getByRole('dialog', { name: `Принять накладную № ${id}` })
const check = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const note = () => screen.getByLabelText('Причина') as HTMLTextAreaElement

// Окно с родителем, который после решения и ошибки перечитывает накладные; ждёт строку first.
async function open(bills: Shipment[], first: string, initialId?: number) {
  function Page() {
    const [list, setList] = useState(bills)
    const again = async () => { if (reread) setList(reread) }
    return <AcceptBillDialog bills={list} initialId={initialId} onDone={async (one, result) => { onDone(one, result); await again() }} onChanged={again} onClose={onClose} />
  }
  const user = userEvent.setup()
  render(<Page />)
  await screen.findByRole('checkbox', { name: first })
  return user
}

describe('AcceptBillDialog', () => {
  it('приехало всё — один accept без недостачи, окно закрывается', async () => {
    const user = await open([five], 'Кеды')
    await user.click(button('Принять 5 коробок'))

    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 2 }, { fileId: 12, sourceRow: 3, count: 2 }, { fileId: 12, sourceRow: 4, count: 1 }], undefined]])
    expect(reject).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose.mock.calls).toEqual([[undefined]]))
    expect(onDone.mock.calls).toEqual([[five, 'accepted']])
  })

  it('часть строк не приехала целиком — сначала accept остальных (с недостачей), потом reject этих, причина общая', async () => {
    const user = await open([five], 'Кеды')
    await user.click(check('K-2'))
    // Отметка строки снимает все её коробки.
    await user.click(check('Сапоги'))
    expect([check('S-1').checked, check('S-2').checked, check('Кеды').checked]).toEqual([false, false, true])
    await user.clear(note())
    await user.type(note(), ' Потеряли ')
    await user.click(button('Принять 2 из 5'))

    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 2, missingBoxes: ['K-2'] }, { fileId: 12, sourceRow: 4, count: 1 }], 'Потеряли']])
    expect(reject.mock.calls).toEqual([[5, 'Потеряли', [{ fileId: 12, sourceRow: 3, count: 2 }]]])
    expect(accept.mock.invocationCallOrder[0]).toBeLessThan(reject.mock.invocationCallOrder[0])
    await waitFor(() => expect(onDone.mock.calls).toEqual([[five, 'accepted']]))
  })

  it('не приехало ничего — только reject, итог «rejected»; причина пустая — отклонить нельзя', async () => {
    const user = await open([five], 'Кеды')
    for (const name of ['Кеды', 'Сапоги', 'Туфли']) await user.click(check(name))
    await user.clear(note())
    expect(button('Отклонить накладную').disabled).toBe(true)
    await user.type(note(), '  ')
    expect(button('Отклонить накладную').disabled).toBe(true)
    await user.type(note(), 'Брак')
    await user.click(button('Отклонить накладную'))

    expect(accept).not.toHaveBeenCalled()
    expect(reject.mock.calls).toEqual([[5, 'Брак', [{ fileId: 12, sourceRow: 2, count: 2 }, { fileId: 12, sourceRow: 3, count: 2 }, { fileId: 12, sourceRow: 4, count: 1 }]]])
    await waitFor(() => expect(onDone.mock.calls).toEqual([[five, 'rejected']]))
  })

  it('отказ упал после приёмки — ошибка в окне, остались непринятые строки с отметками и причиной; повтор — только reject, итог «accepted»', async () => {
    reject.mockRejectedValueOnce(new Error('Нет связи'))
    const user = await open([five], 'Кеды')
    await user.click(check('Сапоги'))
    await user.clear(note())
    await user.type(note(), 'Потеряли')
    const half = bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги'), item(4, 1, 'Туфли', 'accepted')])
    reread = [half]
    boxes.mockResolvedValue([row(3, 'S-1', 'S-2')])
    await user.click(button('Принять 3 из 5'))

    expect((await screen.findByRole('alert')).textContent).toBe('Нет связи')
    expect(onDone).not.toHaveBeenCalled()
    await waitFor(() => expect(button('Отклонить накладную').disabled).toBe(false))
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Сапоги'])
    expect([check('S-1').checked, check('S-2').checked, note().value]).toEqual([false, false, 'Потеряли'])

    reread = [bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги', 'rejected'), item(4, 1, 'Туфли', 'accepted')], { status: 'accepted' })]
    await user.click(button('Отклонить накладную'))
    expect(accept).toHaveBeenCalledTimes(1)
    expect(reject.mock.calls[1]).toEqual([5, 'Потеряли', [{ fileId: 12, sourceRow: 3, count: 2 }]])
    await waitFor(() => expect(onDone.mock.calls).toEqual([[half, 'accepted']]))
    await waitFor(() => expect(onClose.mock.calls).toEqual([[undefined]]))
  })

  it('только ждущие строки переданного состава: решённых и коробок строк, которых в составе нет, — ни в окне, ни в запросе', async () => {
    boxes.mockResolvedValue([row(2, 'K-1'), { fileId: 20, sourceRow: 2, boxes: [{ code: 'X-1', count: 9 }] }, row(9, 'Y-1')])
    const user = await open([bill(5, [item(2, 1, 'Кеды'), item(3, 2, 'Сапоги', 'accepted'), item(4, 1, 'Туфли', 'rejected')])], 'Кеды')
    expect(screen.getAllByRole('checkbox')).toEqual([check('Кеды'), check('K-1')])
    await user.click(button('Принять 1 коробку'))
    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 1 }], undefined]])
  })

  it('коды коробок не известны — у строки одна отметка, «Принять» без числа; снята — строка отклоняется целиком', async () => {
    boxes.mockResolvedValue([row(2), row(3, 'S-1')])
    const user = await open([bill(5, [item(2, 2, 'Кеды'), item(3, 1, 'Сапоги')])], 'Кеды')
    expect(within(screen.getByRole('group', { name: 'Кеды' })).getAllByRole('checkbox')).toEqual([check('Кеды')])
    expect(button('Принять').disabled).toBe(false)

    await user.click(check('Кеды'))
    await user.click(button('Принять 1 из 2'))
    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 3, count: 1 }], undefined]])
    expect(reject.mock.calls).toEqual([[5, 'Не приехала', [{ fileId: 12, sourceRow: 2, count: 2 }]]])
  })

  describe('ответ сервера потерялся', () => {
    const decided = (sapogi: ShipmentItem['status'] = 'rejected') => bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги', sapogi), item(4, 1, 'Туфли', 'accepted')])
    const failed = (status?: number) => Object.assign(new Error('Сбой'), { status })
    // Сапоги не приехали — accept и reject; ответ на reject — reason.
    async function decide(reason: Error) {
      reject.mockRejectedValue(reason)
      const user = await open([five], 'Кеды')
      await user.click(check('Сапоги'))
      await user.click(button('Принять 3 из 5'))
    }

    it.each([['нет связи', undefined], ['502', 502]])('%s, но на сервере накладная решена — успех без ошибки', async (_, status) => {
      shipments.mockResolvedValue([decided()])
      await decide(failed(status))
      await waitFor(() => expect(onClose.mock.calls).toEqual([[undefined]]))
      expect(onDone.mock.calls).toEqual([[five, 'accepted']])
    })

    it('решены не все строки, накладной нет или спросить не удалось — ошибка', async () => {
      for (const answer of [async () => [decided('sent')], async () => [], async () => { throw new Error('Нет связи') }]) {
        shipments.mockImplementation(answer)
        await decide(failed())
        expect((await screen.findByRole('alert')).textContent).toBe('Сбой')
        cleanup()
      }
      expect(onDone).not.toHaveBeenCalled()
    })

    it('409 — ошибка сразу, накладные не спрашивает', async () => {
      shipments.mockResolvedValue([decided()])
      await decide(failed(409))
      expect((await screen.findByRole('alert')).textContent).toBe('Сбой')
      expect(shipments).not.toHaveBeenCalled()
      expect(onDone).not.toHaveBeenCalled()
    })
  })

  describe('несколько накладных', () => {
    const six = bill(6, [item(7, 1, 'Туники')])
    const byBill = async (id: number) => id === 6 ? [row(7, 'U-1')] : fiveBoxes
    const radios = () => screen.queryAllByRole('radio').map((radio) => [radio.textContent, radio.getAttribute('aria-checked')])

    it('решили одну — следующая с начала (отметки и причина), переключателя у последней нет; решили её — закрыто', async () => {
      boxes.mockImplementation(byBill)
      const user = await open([five, six, bill(4, [item(8, 1, 'Шапки', 'accepted')], { status: 'accepted' })], 'Кеды', 5)
      expect(radios()).toEqual([['№ 5', 'true'], ['№ 6', 'false']])
      await user.click(check('K-1'))
      await user.clear(note())
      await user.type(note(), 'Потеряли')
      // Перечитать накладные не удалось (reread нет) — решённая всё равно не показывается снова.
      await user.click(button('Принять 4 из 5'))

      await screen.findByRole('checkbox', { name: 'Туники' })
      expect(billDialog(6)).toBeTruthy()
      expect(radios()).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      expect(check('U-1').checked).toBe(true)
      expect(screen.queryByLabelText('Причина')).toBeNull()
      await waitFor(() => expect(button('Принять 1 коробку').disabled).toBe(false))
      await user.click(button('Принять 1 коробку'))

      expect(accept.mock.calls[1]).toEqual([6, [{ fileId: 12, sourceRow: 7, count: 1 }], undefined])
      await waitFor(() => expect(onClose.mock.calls).toEqual([[undefined]]))
    })

    it('ошибка накладной, с которой окно само ушло, — с её номером; переключили — ошибки нет', async () => {
      boxes.mockImplementation(async (id) => id === 4 ? [row(8, 'H-1')] : byBill(id))
      accept.mockRejectedValue(Object.assign(new Error('Строки уже решены'), { status: 409 }))
      const four = bill(4, [item(8, 1, 'Шапки')])
      const user = await open([five, six, four], 'Кеды', 5)
      reread = [bill(5, [item(2, 2, 'Кеды', 'accepted')], { status: 'accepted' }), six, four]
      await user.click(button('Принять 5 коробок'))

      await screen.findByRole('checkbox', { name: 'Туники' })
      expect(screen.getByRole('alert').textContent).toBe('Накладная № 5: Строки уже решены')
      await waitFor(() => expect(button('Принять 1 коробку').disabled).toBe(false))
      // Ошибка самой накладной № 6 — без номера.
      await user.click(button('Принять 1 коробку'))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Строки уже решены'))
      await user.click(screen.getByRole('radio', { name: '№ 4' }))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('открыта на initialId; переключили, пока коробки грузились, — опоздавший ответ прежней накладной не показан', async () => {
      let late: (rows: RowBoxes[]) => void = () => undefined
      boxes.mockImplementation((id) => id === 5 ? new Promise((resolve) => { late = resolve }) : byBill(id))
      const user = await open([five, six], 'Туники', 6)
      await user.click(screen.getByRole('radio', { name: '№ 5' }))
      expect(billDialog(5)).toBeTruthy()
      expect(button('Принять').disabled).toBe(true)
      await user.click(screen.getByRole('radio', { name: '№ 6' }))
      await screen.findByRole('checkbox', { name: 'Туники' })
      await act(async () => late(fiveBoxes))
      expect(screen.getAllByRole('checkbox')).toEqual([check('Туники'), check('U-1')])
    })
  })
})
