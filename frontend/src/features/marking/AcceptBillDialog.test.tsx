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
const note = () => screen.getByLabelText('Причина') as HTMLInputElement
// Отметка в шапке таблицы: все показанные коробки.
const all = () => check('Все коробки в таблице')
const search = () => screen.getByRole('searchbox', { name: 'Поиск коробки' })
const only = (name: RegExp) => screen.getByRole('radio', { name })
// Строки таблицы коробок: код, артикул, товар, размеры, кодов.
const rows = () => within(screen.getByRole('table', { name: 'Коробки' })).getAllByRole('row').slice(1).map((line) => within(line).getAllByRole('cell').slice(1).map((cell) => cell.textContent))
const codes = () => rows().map(([code]) => code)
// Снять все коробки товара: найти его поиском и снять отметку в шапке.
async function uncheckGoods(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.type(search(), name)
  await user.click(all())
  await user.clear(search())
}

// Окно с родителем, который после решения и ошибки перечитывает накладные; ждёт отметку коробки first.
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
    const user = await open([five], 'K-1')
    await user.click(button('Принять 5 коробок'))

    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 2 }, { fileId: 12, sourceRow: 3, count: 2 }, { fileId: 12, sourceRow: 4, count: 1 }], undefined]])
    expect(reject).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose.mock.calls).toEqual([[undefined]]))
    expect(onDone.mock.calls).toEqual([[five, 'accepted']])
  })

  it('часть строк не приехала целиком — сначала accept остальных (с недостачей), потом reject этих, причина общая', async () => {
    const user = await open([five], 'K-1')
    await user.click(check('K-2'))
    // Товар целиком: поиск по нему и отметка в шапке — остальные коробки не меняются.
    await uncheckGoods(user, 'сапоги')
    expect(['K-1', 'K-2', 'S-1', 'S-2', 'T-1'].map((code) => check(code).checked)).toEqual([true, false, false, false, true])
    await user.clear(note())
    await user.type(note(), ' Потеряли ')
    await user.click(button('Принять 2 из 5'))

    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 2, missingBoxes: ['K-2'] }, { fileId: 12, sourceRow: 4, count: 1 }], 'Потеряли']])
    expect(reject.mock.calls).toEqual([[5, 'Потеряли', [{ fileId: 12, sourceRow: 3, count: 2 }]]])
    expect(accept.mock.invocationCallOrder[0]).toBeLessThan(reject.mock.invocationCallOrder[0])
    await waitFor(() => expect(onDone.mock.calls).toEqual([[five, 'accepted']]))
  })

  it('не приехало ничего — только reject, итог «rejected»; причина пустая — отклонить нельзя', async () => {
    const user = await open([five], 'K-1')
    await user.click(all())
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
    const user = await open([five], 'K-1')
    await uncheckGoods(user, 'Сапоги')
    await user.clear(note())
    await user.type(note(), 'Потеряли')
    const half = bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги'), item(4, 1, 'Туфли', 'accepted')])
    reread = [half]
    boxes.mockResolvedValue([row(3, 'S-1', 'S-2')])
    await user.click(button('Принять 3 из 5'))

    expect((await screen.findByRole('alert')).textContent).toBe('Нет связи')
    expect(onDone).not.toHaveBeenCalled()
    await waitFor(() => expect(button('Отклонить накладную').disabled).toBe(false))
    expect(rows()).toEqual([['S-1', '', 'Сапоги', '', '1'], ['S-2', '', 'Сапоги', '', '1']])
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
    const user = await open([bill(5, [item(2, 1, 'Кеды'), item(3, 2, 'Сапоги', 'accepted'), item(4, 1, 'Туфли', 'rejected')])], 'K-1')
    expect(screen.getAllByRole('checkbox')).toEqual([all(), check('K-1')])
    await user.click(button('Принять 1 коробку'))
    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 1 }], undefined]])
  })

  it('коды коробок не известны — у строки одна отметка, «Принять» без числа; снята — строка отклоняется целиком', async () => {
    boxes.mockResolvedValue([row(2), row(3, 'S-1')])
    const user = await open([bill(5, [item(2, 2, 'Кеды'), item(3, 1, 'Сапоги')])], 'S-1')
    // «Кодов» у такой строки — все коды строки.
    expect(rows()).toEqual([['Вся строка', '', 'Кеды', '', '2'], ['S-1', '', 'Сапоги', '', '1']])
    expect(button('Принять').disabled).toBe(false)

    await user.click(check('Вся строка: Кеды'))
    await user.click(button('Принять 1 из 2'))
    expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 3, count: 1 }], undefined]])
    expect(reject.mock.calls).toEqual([[5, 'Не приехала', [{ fileId: 12, sourceRow: 2, count: 2 }]]])
  })

  describe('таблица коробок', () => {
    // Товары с артикулами: кеды A-10 — две коробки, сапоги B-20 — две.
    const withArticles = bill(5, [{ ...item(2, 2, 'Кеды'), article: 'A-10', sizes: '36-40' }, { ...item(3, 2, 'Сапоги'), article: 'B-20' }])
    const openTable = () => { boxes.mockResolvedValue([row(2, 'K-1', 'K-2'), row(3, 'S-1', 'S-2')]); return open([withArticles], 'K-1') }
    const counts = () => screen.getAllByRole('radio').map((radio) => radio.textContent)

    it('строка — коробка: код, артикул, товар, размеры, кодов; поиск — по коду, артикулу и названию, без учёта регистра', async () => {
      const user = await openTable()
      expect(rows()).toEqual([['K-1', 'A-10', 'Кеды', '36-40', '1'], ['K-2', 'A-10', 'Кеды', '36-40', '1'], ['S-1', 'B-20', 'Сапоги', '', '1'], ['S-2', 'B-20', 'Сапоги', '', '1']])

      for (const [text, found] of [['k-2', ['K-2']], ['b-20', ['S-1', 'S-2']], [' кеды ', ['K-1', 'K-2']]] as const) {
        await user.clear(search())
        await user.type(search(), text)
        expect(codes()).toEqual(found)
      }
      await user.clear(search())
      await user.type(search(), 'нет такой')
      expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
      expect(all().disabled).toBe(true)
    })

    it('отметка в шапке меняет только показанные коробки; спрятанные поиском остаются как были и уходят в запрос', async () => {
      const user = await openTable()
      await user.click(check('K-1'))
      await user.type(search(), 'B-20')
      expect([all().checked, all().indeterminate]).toEqual([true, false])
      await user.click(check('S-1'))
      expect([all().checked, all().indeterminate]).toEqual([false, true])
      // Часть снята — отметка в шапке сначала возвращает все показанные, второй щелчок снимает их.
      await user.click(all())
      expect([check('S-1').checked, check('S-2').checked]).toEqual([true, true])
      await user.click(all())
      await user.clear(search())
      expect(['K-1', 'K-2', 'S-1', 'S-2'].map((code) => check(code).checked)).toEqual([false, true, false, false])

      // Поиск на запрос не влияет: уходят все снятые, а не только показанные.
      await user.type(search(), 'K-2')
      await user.click(button('Принять 1 из 4'))
      expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 2, count: 2, missingBoxes: ['K-1'] }], 'Не приехала']])
      expect(reject.mock.calls).toEqual([[5, 'Не приехала', [{ fileId: 12, sourceRow: 3, count: 2 }]]])
    })

    it('«Не приехали» — только снятые коробки, счётчики в переключателе; вернули отметку — строка остаётся до переключения', async () => {
      const user = await openTable()
      expect(counts()).toEqual(['Все4', 'Не приехали0'])
      await user.click(check('K-2'))
      await user.click(check('S-1'))
      expect(counts()).toEqual(['Все4', 'Не приехали2'])

      await user.click(only(/^Не приехали/))
      expect(codes()).toEqual(['K-2', 'S-1'])
      // Строки не уезжают из-под курсора: возвращённая стоит на месте с отметкой.
      await user.click(check('S-1'))
      expect([codes(), check('S-1').checked, counts()]).toEqual([['K-2', 'S-1'], true, ['Все4', 'Не приехали1']])
      expect(button('Принять 3 из 4').disabled).toBe(false)

      await user.click(only(/^Все/))
      expect(codes()).toEqual(['K-1', 'K-2', 'S-1', 'S-2'])
      await user.click(only(/^Не приехали/))
      expect(codes()).toEqual(['K-2'])
      await user.click(check('K-2'))
      await user.click(only(/^Все/))
      await user.click(only(/^Не приехали/))
      expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    })

    it('двойной щелчок в «Не приехали» не задевает соседнюю коробку', async () => {
      const user = await openTable()
      await user.click(check('K-2'))
      await user.click(check('S-1'))
      await user.click(only(/^Не приехали/))

      await user.dblClick(check('K-2'))
      expect([codes(), check('K-2').checked, check('S-1').checked]).toEqual([['K-2', 'S-1'], false, false])
      // По тексту строки: вторым щелчком браузер выделяет слово — он отметку не меняет.
      await user.dblClick(screen.getByText('K-2'))
      expect([codes(), check('S-1').checked]).toEqual([['K-2', 'S-1'], false])
    })

    it('щелчок по строке — та же отметка; выделили код мышью — отметка не меняется; пока идёт запрос, строки не щёлкаются', async () => {
      const user = await openTable()
      await user.click(screen.getByText('K-2'))
      expect([check('K-1').checked, check('K-2').checked]).toEqual([true, false])
      await user.click(screen.getByText('S-1'))
      await user.click(screen.getByText('K-2'))
      expect([check('K-2').checked, check('S-1').checked]).toEqual([true, false])

      // Код выделен, чтобы скопировать: отпускание мыши в строке — тоже щелчок.
      const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'K-1' } as Selection)
      await user.click(screen.getByText('K-1'))
      expect(check('K-1').checked).toBe(true)
      selection.mockRestore()

      accept.mockReturnValue(new Promise(() => undefined))
      await user.click(button('Принять 3 из 4'))
      await user.click(screen.getByText('K-2'))
      expect([check('K-2').checked, check('K-2').disabled]).toEqual([true, true])
    })

    it('накладную перечитали — поиск и «Не приехали» сброшены: оставшиеся строки видны, отметки на месте', async () => {
      reject.mockRejectedValueOnce(new Error('Нет связи'))
      const user = await open([five], 'K-1')
      await uncheckGoods(user, 'Сапоги')
      await user.type(search(), 'кеды')
      reread = [bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги'), item(4, 1, 'Туфли', 'accepted')])]
      boxes.mockResolvedValue([row(3, 'S-1', 'S-2')])
      await user.click(button('Принять 3 из 5'))

      expect((await screen.findByRole('alert')).textContent).toBe('Нет связи')
      await waitFor(() => expect(button('Отклонить накладную').disabled).toBe(false))
      expect([(search() as HTMLInputElement).value, only(/^Все/).getAttribute('aria-checked'), codes(), check('S-1').checked, check('S-2').checked])
        .toEqual(['', 'true', ['S-1', 'S-2'], false, false])
    })

    it('Esc в поиске с текстом стирает текст и окно не закрывает; в пустом поиске — закрывает', async () => {
      const user = await openTable()
      await user.click(check('K-1'))
      await user.type(search(), 'S-')
      await user.keyboard('{Escape}')
      expect([(search() as HTMLInputElement).value, codes().length, check('K-1').checked]).toEqual(['', 4, false])
      expect(onClose).not.toHaveBeenCalled()

      await user.keyboard('{Escape}')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('другая накладная — поиск и «Не приехали» с начала', async () => {
      boxes.mockImplementation(async (id) => id === 6 ? [row(7, 'U-1')] : fiveBoxes)
      const user = await open([five, bill(6, [item(7, 1, 'Туники')])], 'K-1', 5)
      await user.click(check('K-1'))
      await user.click(only(/^Не приехали/))
      await user.type(search(), 'K')
      await user.click(screen.getByRole('radio', { name: '№ 6' }))

      await screen.findByRole('checkbox', { name: 'U-1' })
      expect([(search() as HTMLInputElement).value, only(/^Все/).getAttribute('aria-checked'), codes()]).toEqual(['', 'true', ['U-1']])
    })
  })

  describe('ответ сервера потерялся', () => {
    const decided = (sapogi: ShipmentItem['status'] = 'rejected') => bill(5, [item(2, 2, 'Кеды', 'accepted'), item(3, 2, 'Сапоги', sapogi), item(4, 1, 'Туфли', 'accepted')])
    const failed = (status?: number) => Object.assign(new Error('Сбой'), { status })
    // Сапоги не приехали — accept и reject; ответ на reject — reason.
    async function decide(reason: Error) {
      reject.mockRejectedValue(reason)
      const user = await open([five], 'K-1')
      await uncheckGoods(user, 'Сапоги')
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
    // Переключатель накладных (не «Все / Не приехали» над таблицей).
    const radios = () => {
      const group = screen.queryByRole('radiogroup', { name: 'Накладная' })
      return group ? within(group).getAllByRole('radio').map((radio) => [radio.textContent, radio.getAttribute('aria-checked')]) : []
    }

    it('решили одну — следующая с начала (отметки и причина), переключателя у последней нет; решили её — закрыто', async () => {
      boxes.mockImplementation(byBill)
      const user = await open([five, six, bill(4, [item(8, 1, 'Шапки', 'accepted')], { status: 'accepted' })], 'K-1', 5)
      expect(radios()).toEqual([['№ 5', 'true'], ['№ 6', 'false']])
      await user.click(check('K-1'))
      await user.clear(note())
      await user.type(note(), 'Потеряли')
      // Перечитать накладные не удалось (reread нет) — решённая всё равно не показывается снова.
      await user.click(button('Принять 4 из 5'))

      await screen.findByRole('checkbox', { name: 'U-1' })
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
      const user = await open([five, six, four], 'K-1', 5)
      reread = [bill(5, [item(2, 2, 'Кеды', 'accepted')], { status: 'accepted' }), six, four]
      await user.click(button('Принять 5 коробок'))

      await screen.findByRole('checkbox', { name: 'U-1' })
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
      const user = await open([five, six], 'U-1', 6)
      await user.click(screen.getByRole('radio', { name: '№ 5' }))
      expect(billDialog(5)).toBeTruthy()
      expect(button('Принять').disabled).toBe(true)
      await user.click(screen.getByRole('radio', { name: '№ 6' }))
      await screen.findByRole('checkbox', { name: 'U-1' })
      await act(async () => late(fiveBoxes))
      expect(screen.getAllByRole('checkbox')).toEqual([all(), check('U-1')])
    })
  })
})
