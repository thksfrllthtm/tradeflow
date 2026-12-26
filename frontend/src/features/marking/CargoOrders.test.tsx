// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { CargoOrders } from './CargoOrders'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'
import { MarkingFileSummary, markingApi } from './markingApi'
import { Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// «Маркировки» логиста: строка — заказ, собранный из заказов, накладных и склада. Сеть подменена; шапка — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { files: vi.fn() } }))
vi.mock('./shipmentsApi', async (importOriginal) => ({ ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), accept: vi.fn(), reject: vi.fn() } }))
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), importers: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const cargo: User = { id: 7, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
const files = vi.mocked(markingApi.files)
const shipments = vi.mocked(shipmentsApi.shipments)
const stock = vi.mocked(importerShipmentsApi.stock)
const accept = vi.mocked(shipmentsApi.accept)
const reject = vi.mocked(shipmentsApi.reject)
const send = vi.mocked(importerShipmentsApi.send)

const NAMES: Record<number, string> = { 2: 'зима.xlsx', 3: 'сапоги.xlsx', 4: 'кеды.xlsx', 5: 'туфли.xlsx', 6: 'отказ.xlsx' }
const REASON = 'Не тот рейс, отправьте после 20 декабря'

// Время — местное (без Z), чтобы часы в ожиданиях не зависели от пояса.
const file = (id: number, clientName: string, rows: number, extra: Partial<MarkingFileSummary> = {}): MarkingFileSummary => ({
  id, name: NAMES[id] ?? `Заказ ${id}.xlsx`, sheet: '', rows, ready: rows, waiting: 0, ask: 0, checked: false, remarks: 0, checkedRows: rows, sent: rows, processing: 0, received: rows, rejected: 0,
  hasSource: true, createdBy: 1, returnedAt: null, createdByName: '', clientId: 1, clientName, createdAt: '2026-12-10T09:15:00', updatedAt: '', aiSkipped: false, shipped: 0, shippedPart: 0,
  accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0, applied: 0, cargoWaiting: 0, holdsCodes: false, editAsked: 0, editOpen: 0, rowsAsked: 0, importerId: null,
  importerName: '', free: false, direct: 0, importerWaiting: 0, toCirculate: 0, toHand: 0, importerActs: false, ...extra,
})
const item = (fileId: number, sourceRow: number, count: number, status: ShipmentItem['status'], extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId, fileName: NAMES[fileId] ?? `Заказ ${fileId}.xlsx`, sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count, status, ...extra })
const bill = (id: number, status: Shipment['status'], clientName: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status, note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, rejectedBySystem: false,
  codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id - 70}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id - 70}T20:00:00`, items, ...extra,
})
const at = (fileId: number, sourceRow: number, extra: Partial<CargoStockRow>): CargoStockRow =>
  ({ fileId, fileName: NAMES[fileId], fileCreatedAt: '', clientName: '', sourceRow, name: '', article: '', sizes: '', atCargo: 0, sent: 0, accepted: 0, ...extra })

// Как отдаёт сервер, новые сверху. «Туфли» (№ 85) целиком у логиста; «кеды» (№ 86, № 83): две строки поставщика KNR ждут, одна у логиста; «сапоги» (№ 82)
// ждут импортёра; «зима» (№ 81) уже у клиента; «отказ» (№ 84) отклонён целиком — в списке заказов его нет.
const fileList = () => [file(5, 'ТОО Алтын', 2, { accepted: 2 }), file(4, 'ИП Сёмин', 3, { accepted: 1, acceptedPart: 1 }), file(3, 'Alina', 1, { accepted: 1 }),
  file(2, '', 1, { accepted: 1, importer: 1, circulated: 1, handed: 1 })]
const waitingBill = () => bill(86, 'sent', 'KNR', [item(4, 1, 60, 'sent', { article: 'K23-08', boxCode: '15271-003' }), item(4, 2, 30, 'sent')])
const billList = () => [
  waitingBill(),
  bill(85, 'accepted', 'ТОО Алтын', [item(5, 1, 30, 'accepted', { boxCode: '15271-004' }), item(5, 2, 20, 'accepted')]),
  bill(84, 'rejected', 'KNR', [item(6, 1, 64, 'rejected', { orderClient: 'Ким', note: REASON })], { note: REASON }),
  bill(83, 'accepted', 'ИП Сёмин', [item(4, 3, 10, 'accepted')]),
  bill(82, 'accepted', 'Alina', [item(3, 1, 15, 'accepted')]),
  bill(81, 'accepted', '', [item(2, 1, 15, 'accepted')]),
]
const stockList = () => [at(5, 1, { atCargo: 30 }), at(5, 2, { atCargo: 20 }), at(4, 3, { atCargo: 10 }), at(3, 1, { sent: 15 }), at(2, 1, { accepted: 15 })]
// Накладную 86 приняли.
const acceptedBills = () => billList().map((one): Shipment => one.id === 86 ? { ...one, status: 'accepted', items: one.items.map((row) => ({ ...row, status: 'accepted' })) } : one)
const acceptedStock = () => [at(4, 1, { atCargo: 60 }), at(4, 2, { atCargo: 30 }), ...stockList()]

beforeEach(() => {
  vi.resetAllMocks()
  // Даты этого года — без года: «сегодня» закреплено.
  vi.setSystemTime(new Date(2026, 11, 21, 12))
  window.history.replaceState(null, '', '/marking')
  files.mockResolvedValue(fileList())
  shipments.mockResolvedValue(billList())
  stock.mockResolvedValue(stockList())
  vi.mocked(shipmentsApi.boxes).mockResolvedValue([
    { fileId: 4, sourceRow: 1, boxes: [{ code: '15271-003-001', count: 30 }, { code: '15271-003-002', count: 30 }] }, { fileId: 4, sourceRow: 2, boxes: [{ code: '15271-005-001', count: 30 }] },
  ])
  vi.mocked(importerShipmentsApi.importers).mockResolvedValue([{ id: 9, name: 'ТОО Импорт' }, { id: 10, name: 'Ли Импорт' }])
  send.mockResolvedValue({} as ImporterShipment)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

async function open() {
  const actor = userEvent.setup()
  render(<CargoOrders user={cargo} onLogout={() => {}} />)
  await waitFor(() => expect(screen.queryByText('Загружаем…')).toBeNull())
  return actor
}
async function openAll() {
  const actor = await open()
  await actor.click(tab('Все'))
  return actor
}

const address = () => window.location.pathname + window.location.search
const tab = (name: string) => within(screen.getByRole('radiogroup', { name: 'Заказы' })).getByRole('radio', { name: new RegExp(`^${name}\\d+$`) })
const tabs = () => within(screen.getByRole('radiogroup', { name: 'Заказы' })).getAllByRole('radio').map((one) => one.textContent)
const chosen = () => within(screen.getByRole('radiogroup', { name: 'Заказы' })).getAllByRole('radio', { checked: true }).map((one) => one.textContent)
// Номера накладных — с неразрывным пробелом после «№»; здесь — с обычным.
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u00A0/g, ' ')
const names = () => within(screen.getByRole('table')).queryAllByRole('link').map((one) => plain(one.textContent))
const link = (name: string) => screen.getByRole('link', { name: (text) => plain(text) === name })
const row = (name: string) => link(name).closest('tr') as HTMLTableRowElement
const cell = (name: string, column: string) => row(name).querySelector(`td.mkl-${column}-col`) as HTMLElement
const subs = (name: string) => [...row(name).querySelectorAll('.mkl-sub')].map((one) => plain(one.textContent))
const badge = (name: string) => { const one = cell(name, 'state').querySelector('.badge'); return [one?.textContent, one?.className] }
const actions = () => within(screen.getByRole('table')).queryAllByRole('button').map((one) => plain(one.getAttribute('aria-label')))
const button = (name: string) => screen.getByRole('button', { name: (text) => plain(text) === name })
const search = () => screen.getByRole('searchbox', { name: 'Поиск заказов' })
const dialog = () => within(screen.getByRole('dialog'))

describe('CargoOrders: импортёр заказа', () => {
  it.each([[9, 'ТОО Импорт'], [77, undefined], [null, undefined]])('импортёр заказа %s — выбран заранее, если он есть в списке', async (importerId, name) => {
    files.mockResolvedValue([file(5, 'ТОО Алтын', 2, { accepted: 2, importerId })])
    const actor = await openAll()
    await actor.click(button('Отправить заказ: накладная № 85'))
    await dialog().findByRole('radio', { name: 'ТОО Импорт' })
    expect(dialog().queryAllByRole('radio', { checked: true }).map((one) => one.closest('label')?.textContent)).toEqual(name ? [name] : [])
  })

  it('логист выбрал другого — коды уходят выбранному, а не импортёру заказа', async () => {
    files.mockResolvedValue([file(5, 'ТОО Алтын', 2, { accepted: 2, importerId: 9 })])
    const actor = await openAll()
    await actor.click(button('Отправить заказ: накладная № 85'))
    await actor.click(await dialog().findByRole('radio', { name: 'Ли Импорт' }))
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0][0]).toBe(10)
  })
})

describe('CargoOrders: таблица', () => {
  it('столбцы, подписи поиска и вкладок; ждущие первыми, дальше — как отдал сервер, отклонённый целиком — в конце; создания и подзаголовка нет', async () => {
    await openAll()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Маркировки')
    expect(screen.getAllByRole('columnheader').map((one) => one.getAttribute('aria-label') ?? one.textContent?.replace(/\u00AD/g, '')))
      .toEqual(['№', 'Клиент', 'Накладная', 'Принято', 'У импортёра', 'Введено в оборот', 'У клиента', 'Статус', 'Действие'])
    expect(tabs()).toEqual(['Принять1', 'Отправить импортёру1', 'Отправлено2', 'Отклонено1', 'Все5'])
    expect(names()).toEqual(['№ 86, № 83', '№ 85', '№ 82', '№ 81', '№ 84'])
    expect(search().getAttribute('placeholder')).toBe('Клиент, накладная или коробка')
    expect(screen.queryByText(/m-ark\.asia/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Создать заказ|Удалить/ })).toBeNull()
  })

  it('клиент — из заказа (нет — «—»), отправитель — у накладной; заголовок — накладные, под ним отправитель, строки и дата заказа', async () => {
    await openAll()
    expect(['№ 86, № 83', '№ 81', '№ 84'].map((name) => cell(name, 'client').textContent)).toEqual(['ИП Сёмин', '—', 'Ким'])
    expect(subs('№ 86, № 83')).toEqual(['от KNR', '3 строки · 10.12, 09:15'])
    expect(subs('№ 85')).toEqual(['2 строки · 10.12, 09:15'])
    // Заказа нет — дата накладной.
    expect(subs('№ 84')).toEqual(['от KNR', '1 строка · 14.12, 08:05'])
  })

  it('накладных больше трёх — первые три «и ещё N», все — подсказкой', async () => {
    shipments.mockResolvedValue([90, 89, 88, 87, 86].map((id, index) => bill(id, 'accepted', 'Alina', [item(3, index + 1, 5, 'accepted')])))
    await openAll()
    expect(plain(link('№ 90, № 89, № 88 и ещё 2').getAttribute('data-tip'))).toBe('№ 90, № 89, № 88, № 87, № 86')
  })

  it('накладных у заказа нет — «Без накладной»', async () => {
    files.mockResolvedValue([file(5, 'ТОО Алтын', 2)]); shipments.mockResolvedValue([])
    await openAll()
    expect([names(), actions(), subs('Без накладной')]).toEqual([['Без накладной'], ['Отправить заказ: без накладной'], ['2 строки · 10.12, 09:15']])
    expect(link('Без накладной').getAttribute('href')).toBe('/marking/5')
  })

  it('имени файла нет ни в тексте, ни в подсказках и подписях', async () => {
    await openAll()
    expect(names()).toHaveLength(5)
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it('этапы — по строкам заказа: число, процент и подпись полоски; у отклонённого целиком — нули', async () => {
    await openAll()
    const stages = (name: string) => [...row(name).querySelectorAll('td.mkl-stage-col')].map((one) => `${one.querySelector('.mkl-stage-done')?.textContent} ${one.querySelector('.mkl-stage-pct')?.textContent}`)
    const labels = (name: string) => within(row(name)).getAllByRole('progressbar').map((one) => one.getAttribute('aria-label'))
    expect(stages('№ 86, № 83')).toEqual(['1 33%', '0 0%', '0 0%', '0 0%'])
    expect(labels('№ 86, № 83')).toEqual(['Принято: 1 из 3 строк · частично: 1 · ваш ход', 'У импортёра: 0 из 3 строк', 'Введено в оборот: 0 из 3 строк', 'У клиента: 0 из 3 строк'])
    expect(stages('№ 81')).toEqual(['1 100%', '1 100%', '1 100%', '1 100%'])
    expect(stages('№ 84')).toEqual(['0 0%', '0 0%', '0 0%', '0 0%'])
  })

  it('жёлтая — одна ячейка, где ход логиста: ждёт приёмки — «Принято», можно отправить — «У импортёра»; без действия — нет', async () => {
    await openAll()
    // Класс ячейки, её подсказка, тон и подпись полоски — у каждой жёлтой.
    const mine = (name: string) => [...row(name).querySelectorAll('td.mkl-stage-mine')].map((one) => {
      const bar = within(one as HTMLElement).getByRole('progressbar')
      return [one.getAttribute('data-tip'), bar.className, bar.getAttribute('aria-label')]
    })
    // У «кед» одна строка уже принята, и отправить её можно, но сначала — приёмка остальных.
    const take = 'Принято: 1 из 3 строк · частично: 1 · ваш ход', give = 'У импортёра: 0 из 2 строк · ваш ход'
    expect(mine('№ 86, № 83')).toEqual([[take, 'progress warn', take]])
    expect(mine('№ 85')).toEqual([[give, 'progress warn', give]])
    expect(['№ 82', '№ 81', '№ 84'].map(mine)).toEqual([[], [], []])
    expect(document.querySelectorAll('.progress.warn')).toHaveLength(2)
  })

  it('статус — самое срочное у заказа, «: N» — когда не все его строки', async () => {
    await openAll()
    expect(['№ 86, № 83', '№ 85', '№ 82', '№ 81', '№ 84'].map(badge)).toEqual([
      ['Ждёт приёмки: 2', 'badge warn'], ['Принято', 'badge ok'], ['Отправлено импортёру', 'badge ok'], ['У клиента', 'badge ok'], ['Отклонено', 'badge error'],
    ])
  })

  it('вернул импортёр — «Вернул импортёр: N», и заказ снова можно отправить', async () => {
    stock.mockResolvedValue([at(3, 1, { atCargo: 15, returned: { boxes: null, count: 15, note: 'Брак', bySystem: false, at: '' } }), at(5, 1, { atCargo: 30, returned: { boxes: null, count: 5, note: 'Брак', bySystem: false, at: '' } }), at(5, 2, { atCargo: 20 })])
    await openAll()
    expect([badge('№ 82'), badge('№ 85')]).toEqual([['Вернул импортёр', 'badge error'], ['Вернул импортёр: 1', 'badge error']])
    expect(button('Отправить заказ: накладная № 82')).toBeTruthy()
  })

  it('больше 25 заказов — страницы: старый ждущий — на первой, № сквозной; смена поиска и вкладки возвращает на первую', async () => {
    // Новые сверху; ждёт только самый старый (№ 101).
    const ids = Array.from({ length: 27 }, (_, index) => 127 - index)
    files.mockResolvedValue(ids.map((id) => file(id, 'ИП Сёмин', 1)))
    shipments.mockResolvedValue(ids.map((id) => bill(id, id === 101 ? 'sent' : 'accepted', 'ИП Сёмин', [item(id, 1, 5, id === 101 ? 'sent' : 'accepted')], { createdAt: '2026-12-10T08:05:00' })))
    stock.mockResolvedValue(ids.filter((id) => id !== 101).map((id) => at(id, 1, { atCargo: 5 })))
    const actor = await openAll()
    const pager = () => within(screen.getByRole('navigation', { name: 'Страницы' }))
    const numbers = () => [...document.querySelectorAll('tbody td.mkl-num-col')].map((one) => one.textContent)
    expect(names()).toHaveLength(25)
    expect(names().slice(0, 2)).toEqual(['№ 101', '№ 127'])
    expect(screen.getByText(/^Показано/).textContent).toBe('Показано 25 из 27')

    await actor.click(pager().getByRole('button', { name: '2' }))
    expect([names(), numbers()]).toEqual([['№ 103', '№ 102'], ['26', '27']])
    await actor.type(search(), 'семин')
    expect(pager().getByRole('button', { name: '1' }).getAttribute('aria-current')).toBe('page')
    expect(names()).toHaveLength(25)

    await actor.click(pager().getByRole('button', { name: 'Следующая страница' }))
    expect(names()).toHaveLength(2)
    await actor.click(tab('Отправить импортёру'))
    expect(names()[0]).toBe('№ 127')
    expect(names()).toHaveLength(25)
  })
})

describe('CargoOrders: вкладки', () => {
  it('открывается первая, где есть что делать: «Принять», нечего принять — «Отправить импортёру», нечего и отправить — «Все»', async () => {
    await open()
    expect([chosen(), names()]).toEqual([['Принять1'], ['№ 86, № 83']])
    cleanup()

    shipments.mockResolvedValue(billList().slice(1))
    await open()
    expect([chosen(), names()]).toEqual([['Отправить импортёру2'], ['№ 85', '№ 83']])
    cleanup()

    stock.mockResolvedValue([])
    await open()
    expect(chosen()).toEqual(['Все5'])
  })

  it('выбранная вкладка, поиск и страница — в адресе: после обновления страницы те же, а не первая вкладка с делом', async () => {
    const actor = await open()
    expect(address()).toBe('/marking')
    await actor.click(tab('Отправлено'))
    await actor.type(search(), '82')
    expect(address()).toBe('/marking?tab=gone&q=82')
    expect(names()).toEqual(['№ 82'])
    cleanup()

    await open()
    expect(chosen()).toEqual(['Отправлено2'])
    expect((search() as HTMLInputElement).value).toBe('82')
    expect(names()).toEqual(['№ 82'])
  })

  it('страница из адреса (?page=2) открывается после обновления; смена вкладки убирает её из адреса', async () => {
    const ids = Array.from({ length: 27 }, (_, index) => 127 - index)
    files.mockResolvedValue(ids.map((id) => file(id, 'ИП Сёмин', 1)))
    shipments.mockResolvedValue(ids.map((id) => bill(id, 'accepted', 'ИП Сёмин', [item(id, 1, 5, 'accepted')], { createdAt: '2026-12-10T08:05:00' })))
    stock.mockResolvedValue(ids.map((id) => at(id, 1, { atCargo: 5 })))
    const actor = await openAll()
    await actor.click(within(screen.getByRole('navigation', { name: 'Страницы' })).getByRole('button', { name: '2' }))
    expect(address()).toBe('/marking?tab=all&page=2')
    cleanup()

    const again = await open()
    expect(names()).toHaveLength(2)
    await again.click(tab('Отправить импортёру'))
    expect(address()).toBe('/marking?tab=send')
  })

  it('заметный счётчик — только у «Принять» и «Отправить импортёру», где есть заказы', async () => {
    const tones = () => screen.getAllByRole('radio').map((one) => one.querySelector('.count')?.className)
    await open()
    expect(tones()).toEqual(['count warn', 'count warn', 'count', 'count', 'count'])
    cleanup()
    shipments.mockResolvedValue([]); stock.mockResolvedValue([])
    await open()
    expect(tones()).toEqual(['count', 'count', 'count', 'count', 'count'])
  })

  it('пустая вкладка — свой текст; передач нет вовсе — «Передач от клиентов пока нет» на всю ширину', async () => {
    files.mockResolvedValue([file(3, 'Alina', 1)]); shipments.mockResolvedValue([]); stock.mockResolvedValue([])
    const actor = await open()
    for (const [name, text] of [['Принять', 'Всё, что приехало, уже принято'], ['Отправить импортёру', 'Нет заказов, готовых к отправке'],
      ['Отправлено', 'Импортёру пока ничего не отправляли'], ['Отклонено', 'Отклонённых накладных нет']]) {
      await actor.click(tab(name))
      expect(screen.getByText(text)).toBeTruthy()
    }
    cleanup()

    // Новый заход, а не обновление страницы: выбранной вкладки в адресе нет.
    window.history.replaceState(null, '', '/marking')
    files.mockResolvedValue([])
    await open()
    expect(chosen()).toEqual(['Все0'])
    expect(screen.getByText('Передач от клиентов пока нет').closest('td')?.colSpan).toBe(9)
  })

  it('часть строк заказа ждёт приёмки — на «Отправить импортёру» его нет, хотя принятые есть; приняли остальные — появился', async () => {
    stock.mockResolvedValue(stockList().filter((one) => one.fileId === 4))
    const actor = await open()
    await actor.click(tab('Отправить импортёру'))
    expect([names(), screen.queryByText('Нет заказов, готовых к отправке') !== null]).toEqual([[], true])
    cleanup()

    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await open()
    expect([chosen(), actions()]).toEqual([['Отправить импортёру2'], ['Отправить заказ: накладная № 85', 'Отправить заказ: накладные № 86, № 83']])
  })

  it('кнопка — одна, по вкладке; на «Отправлено» и «Отклонено» нет, даже когда заказ можно принять или отправить', async () => {
    // У «кед» ещё и строка у импортёра и отклонённая строка, у «туфель» — часть кодов ждёт импортёра.
    shipments.mockResolvedValue([bill(87, 'rejected', 'KNR', [item(4, 4, 5, 'rejected')]), ...billList()])
    stock.mockResolvedValue([at(5, 1, { atCargo: 10, sent: 20 }), at(4, 3, { atCargo: 5, accepted: 5 })])
    const actor = await openAll()
    expect(actions()).toEqual(['Принять заказ: накладные № 87, № 86, № 83', 'Отправить заказ: накладная № 85'])
    await actor.click(tab('Принять'))
    expect(actions()).toEqual(['Принять заказ: накладные № 87, № 86, № 83'])
    await actor.click(tab('Отправить импортёру'))
    expect(actions()).toEqual(['Отправить заказ: накладная № 85'])
    await actor.click(tab('Отправлено'))
    expect([names(), actions()]).toEqual([['№ 87, № 86, № 83', '№ 85'], []])
    await actor.click(tab('Отклонено'))
    expect([names(), actions()]).toEqual([['№ 87, № 86, № 83', '№ 84'], []])
    expect(badge('№ 87, № 86, № 83')).toEqual(['Отклонено: 1', 'badge error'])
  })

  it('жёлтая ячейка этапа — по вкладке, как кнопка: на «Отправлено» и «Отклонено» её нет, даже когда заказ можно принять или отправить', async () => {
    // Данные — как в тесте о кнопке: «кеды» и «туфли» есть и на этих вкладках.
    shipments.mockResolvedValue([bill(87, 'rejected', 'KNR', [item(4, 4, 5, 'rejected')]), ...billList()])
    stock.mockResolvedValue([at(5, 1, { atCargo: 10, sent: 20 }), at(4, 3, { atCargo: 5, accepted: 5 })])
    const actor = await openAll()
    // Номера жёлтых этапов у каждой строки таблицы.
    const mine = () => names().map((name) => [...row(name as string).querySelectorAll('td.mkl-stage-col')].flatMap((one, index) => one.classList.contains('mkl-stage-mine') ? [index] : []))
    await actor.click(tab('Принять'))
    expect([names(), mine()]).toEqual([['№ 87, № 86, № 83'], [[0]]])
    await actor.click(tab('Отправить импортёру'))
    expect([names(), mine()]).toEqual([['№ 85'], [[1]]])
    for (const [name, orders] of [['Отправлено', ['№ 87, № 86, № 83', '№ 85']], ['Отклонено', ['№ 87, № 86, № 83', '№ 84']]] as const) {
      await actor.click(tab(name))
      expect(names()).toEqual(orders)
      expect(document.querySelector('.mkl-stage-mine')).toBeNull()
      expect(document.querySelector('.progress.warn')).toBeNull()
    }
  })
})

describe('CargoOrders: поиск', () => {
  it.each([
    ['номер накладной', '№ 86', ['№ 86, № 83']], ['код коробок строки', '15271-003', ['№ 86, № 83']], ['код одной коробки', '15271-003-002', ['№ 86, № 83']],
    ['артикул', 'k23-08', ['№ 86, № 83']], ['клиент, «е» вместо «ё»', 'семин', ['№ 86, № 83']], ['отправитель', 'knr', ['№ 86, № 83', '№ 84']], ['файл', 'САПОГИ', ['№ 82']],
  ])('%s — «%s»', async (_, query, found) => {
    const actor = await openAll()
    await actor.type(search(), query)
    expect(names()).toEqual(found)
  })

  it('действует внутри вкладки; ничего не нашлось — «Ничего не найдено…»', async () => {
    const actor = await open()
    await actor.type(search(), '15271-004')
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    await actor.click(tab('Все'))
    expect(names()).toEqual(['№ 85'])
  })
})

describe('CargoOrders: открыть заказ', () => {
  it('строка и ссылка — страница заказа', async () => {
    const actor = await openAll()
    expect(link('№ 86, № 83').getAttribute('href')).toBe('/marking/4')
    await actor.click(cell('№ 86, № 83', 'client'))
    expect(address()).toBe('/marking/4')
  })

  it('отклонено всё — подробности накладной (там причина), а не заказ, которого логисту не открыть', async () => {
    const actor = await openAll()
    expect(link('№ 84').getAttribute('href')).toBe('/marking/acceptance?id=84')
    await actor.click(cell('№ 84', 'client'))
    expect(address()).toBe('/marking/acceptance?id=84')
  })

  it('щелчок по кнопке и рядом с ней заказ не открывает', async () => {
    const actor = await openAll()
    for (const name of ['Принять заказ: накладные № 86, № 83', 'Отправить заказ: накладная № 85']) {
      await actor.click(button(name))
      expect(address()).toBe('/marking?tab=all')
      await actor.click(dialog().getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      await actor.click(button(name).closest('td') as HTMLElement)
      expect(address()).toBe('/marking?tab=all')
    }
    expect(accept).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(files).toHaveBeenCalledTimes(1)
  })
})

describe('CargoOrders: загрузка', () => {
  it('идёт — «Загружаем…», без таблицы', () => {
    files.mockReturnValue(new Promise(() => {}))
    render(<CargoOrders user={cargo} onLogout={() => {}} />)
    expect(screen.getByText('Загружаем…')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it.each([['заказы', files], ['накладные', shipments], ['склад', stock]])('не пришли %s — ошибка без таблицы, «Повторить» загружает снова', async (_, api) => {
    api.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await open()
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect(screen.queryByRole('table')).toBeNull()
    await actor.click(button('Повторить'))
    expect(await screen.findByRole('table')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(chosen()).toEqual(['Принять1'])
    for (const one of [files, shipments, stock]) expect(one).toHaveBeenCalledTimes(2)
  })
})

describe('CargoOrders: приёмка и отправка', () => {
  const openAccept = async (actor: ReturnType<typeof userEvent.setup>) => {
    await actor.click(button('Принять заказ: накладные № 86, № 83'))
    await screen.findByRole('checkbox', { name: '15271-003-002' })
  }
  const importer = () => screen.findByRole('radio', { name: 'ТОО Импорт' })
  const ref = (sourceRow: number, count: number) => ({ fileId: 4, sourceRow, count })

  it('«Принять» → окно накладной → тост → «Отправить импортёру» → отправка всего, что у логиста; вкладка сама не переключается', async () => {
    const actor = await open()
    await openAccept(actor)
    expect(screen.getByRole('dialog', { name: 'Принять накладную № 86' })).toBeTruthy()
    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await actor.click(dialog().getByRole('button', { name: 'Принять 3 коробки' }))

    const toast = (await screen.findByText('Накладная № 86 принята')).closest('.toast') as HTMLElement
    expect(accept).toHaveBeenCalledTimes(1)
    expect(accept).toHaveBeenCalledWith(86, [ref(1, 60), ref(2, 30)], undefined)
    expect(reject).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(toast.getAttribute('role')).toBe('status')
    // Принимать больше нечего, но человек остаётся на своей вкладке.
    expect([chosen(), names()]).toEqual([['Принять0'], []])
    expect(screen.getByText('Всё, что приехало, уже принято')).toBeTruthy()

    await actor.click(within(toast).getByRole('button', { name: 'Отправить импортёру' }))
    expect(screen.getByRole('dialog', { name: 'Отправить импортёру' })).toBeTruthy()
    expect(screen.queryByText('Накладная № 86 принята')).toBeNull()
    await actor.click(await importer())
    expect(dialog().getByText('Отправятся 3 строки (100 кодов)')).toBeTruthy()
    stock.mockResolvedValue([1, 2, 3].map((sourceRow) => at(4, sourceRow, { sent: 10 })))
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))

    expect(await screen.findByText('Отправлено импортёру', { selector: '.toast-body' })).toBeTruthy()
    expect(send.mock.calls).toEqual([[9, [ref(1, 60), ref(2, 30), ref(3, 10)], expect.stringMatching(/.{16,}/)]])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chosen()).toEqual(['Принять0'])
    await actor.click(tab('Отправлено'))
    expect(badge('№ 86, № 83')).toEqual(['Отправлено импортёру', 'badge ok'])
    expect(address()).toBe('/marking?tab=gone')
  })

  it('не приехало ничего — накладная отклонена с причиной; тост не зовёт отправлять, хотя у логиста есть коды этого заказа', async () => {
    const actor = await open()
    await openAccept(actor)
    for (const name of ['Товар 1 · K23-08', 'Товар 2']) await actor.click(dialog().getByRole('checkbox', { name }))
    shipments.mockResolvedValue(billList().map((one): Shipment => one.id === 86 ? { ...one, status: 'rejected', items: one.items.map((line) => ({ ...line, status: 'rejected' })) } : one))
    await actor.click(dialog().getByRole('button', { name: 'Отклонить накладную' }))

    const toast = (await screen.findByText('Накладная № 86 отклонена')).closest('.toast') as HTMLElement
    expect(reject.mock.calls).toEqual([[86, 'Не приехала', [ref(1, 60), ref(2, 30)]]])
    expect(accept).not.toHaveBeenCalled()
    expect(within(toast).queryByRole('button', { name: 'Отправить импортёру' })).toBeNull()
    await actor.click(tab('Отклонено'))
    expect(badge('№ 86, № 83')).toEqual(['Отклонено: 2', 'badge error'])
  })

  it('у заказа ждут две накладные — после первой окно показывает вторую, отправить тост ещё не предлагает', async () => {
    const second = bill(87, 'sent', 'KNR', [item(4, 5, 5, 'sent')])
    shipments.mockResolvedValue([second, ...billList()])
    const actor = await open()
    await actor.click(button('Принять заказ: накладные № 87, № 86, № 83'))
    await actor.click(within(await screen.findByRole('dialog', { name: 'Принять накладную № 87' })).getByRole('radio', { name: '№ 86' }))
    await screen.findByRole('checkbox', { name: '15271-003-002' })
    shipments.mockResolvedValue([second, ...acceptedBills()]); stock.mockResolvedValue(acceptedStock())
    await actor.click(dialog().getByRole('button', { name: 'Принять 3 коробки' }))

    const toast = (await screen.findByText('Накладная № 86 принята')).closest('.toast') as HTMLElement
    expect(within(toast).queryByRole('button', { name: 'Отправить импортёру' })).toBeNull()
    expect(await screen.findByRole('dialog', { name: 'Принять накладную № 87' })).toBeTruthy()
  })

  it('409, а накладная тем временем решена — окно закрывается, ошибка сервера — тостом, список перечитан', async () => {
    accept.mockRejectedValue(Object.assign(new Error('Накладная уже решена'), { status: 409 }))
    const actor = await open()
    await openAccept(actor)
    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await actor.click(dialog().getByRole('button', { name: 'Принять 3 коробки' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const toast = screen.getByRole('alert')
    expect(toast.className).toBe('toast error')
    expect(toast.textContent).toContain('Накладная уже решена')
    expect(within(toast).queryByRole('button', { name: 'Отправить импортёру' })).toBeNull()
    expect(tabs()[0]).toBe('Принять0')
  })

  it('приняли, а перечитать не удалось — прежний список остаётся, над ним ошибка и «Повторить»', async () => {
    const actor = await open()
    await openAccept(actor)
    shipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    await actor.click(dialog().getByRole('button', { name: 'Принять 3 коробки' }))

    expect(await screen.findByText('Накладная № 86 принята')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect([chosen(), names()]).toEqual([['Принять1'], ['№ 86, № 83']])

    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await actor.click(button('Повторить'))
    await waitFor(() => expect(tabs()[0]).toBe('Принять0'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('409 без остатков (коды уже не у него) — ошибка в окне, заказы, накладные и склад перечитаны', async () => {
    shipments.mockResolvedValue(billList().slice(1))
    const actor = await open()
    await actor.click(tab('Отправить импортёру'))
    await actor.click(button('Отправить заказ: накладная № 83'))
    await actor.click(await importer())
    send.mockRejectedValueOnce(Object.assign(new Error('Приёмку отменили'), { status: 409 }))
    const calls = [files, shipments, stock].map((api) => api.mock.calls.length)
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))
    expect(await screen.findByText('Приёмку отменили')).toBeTruthy()
    await waitFor(() => expect([files, shipments, stock].map((api) => api.mock.calls.length)).toEqual(calls.map((count) => count + 1)))
  })

  it('409 при отправке: количество уменьшено, повтор — с новым ключом; опоздавший ответ прежней загрузки список не портит', async () => {
    shipments.mockResolvedValue(billList().slice(1))
    const actor = await open()
    await actor.click(tab('Отправить импортёру'))
    await actor.click(button('Отправить заказ: накладная № 83'))
    await actor.click(await importer())
    send.mockRejectedValueOnce(Object.assign(new Error('Кодов меньше'), { status: 409, short: [{ fileId: 4, sourceRow: 3, stock: 4 }] }))
    let late = (_: MarkingFileSummary[]) => {}
    files.mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))
    expect(await screen.findByText(/Мы уменьшили количество/)).toBeTruthy()

    // Отправлено — и новый список пришёл раньше, чем тот, что запросили после 409.
    files.mockResolvedValue([file(5, 'Новый клиент', 2)])
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))
    expect(await screen.findByText('Отправлено импортёру', { selector: '.toast-body' })).toBeTruthy()
    expect(send.mock.calls.map(([to, items]) => [to, items])).toEqual([[9, [ref(3, 10)]], [9, [ref(3, 4)]]])
    expect(send.mock.calls[0][2]).not.toBe(send.mock.calls[1][2])

    await act(async () => late(fileList()))
    expect(files).toHaveBeenCalledTimes(3)
    expect(cell('№ 85', 'client').textContent).toBe('Новый клиент')
  })
})
