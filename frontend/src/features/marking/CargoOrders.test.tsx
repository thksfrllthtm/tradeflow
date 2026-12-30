// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { navigate } from '@/shared/router/router'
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
  codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id - 70}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id - 70}T20:00:00`,
  items: items.map((one) => ({ decidedAt: one.status === 'sent' ? null : `2026-12-${id - 70}T20:00:00`, ...one })), ...extra,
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
const stockList = () => [at(5, 1, { atCargo: 30 }), at(5, 2, { atCargo: 20 }), at(4, 3, { atCargo: 10 }), at(3, 1, { sent: 15, sentTo: 'ТОО Импорт', sentAt: '2026-12-20T10:00:00', sentSince: '2026-12-20T10:00:00' }),
  at(2, 1, { accepted: 15, circulated: 15, handed: 15, acceptedBy: 'Ли Импорт', sentAt: '2026-12-12T10:00:00', acceptedAt: '2026-12-13T10:00:00', circulatedAt: '2026-12-15T10:00:00', handedAt: '2026-12-18T10:00:00' })]
// Накладную 86 приняли.
const acceptedBills = () => billList().map((one): Shipment => one.id === 86 ? { ...one, status: 'accepted', items: one.items.map((row) => ({ ...row, status: 'accepted' })) } : one)
const acceptedStock = () => [at(4, 1, { atCargo: 60 }), at(4, 2, { atCargo: 30 }), ...stockList()]
// 27 заказов по одной строке, новые сверху (№ 127–101): все на складе, а waiting ждёт приёмки.
function manyOrders(waiting = 0) {
  const ids = Array.from({ length: 27 }, (_, index) => 127 - index), createdAt = '2026-12-10T08:05:00'
  files.mockResolvedValue(ids.map((id) => file(id, 'ИП Сёмин', 1)))
  shipments.mockResolvedValue(ids.map((id) => bill(id, id === waiting ? 'sent' : 'accepted', 'ИП Сёмин', [item(id, 1, 5, id === waiting ? 'sent' : 'accepted', { decidedAt: null })], { createdAt, decidedAt: null })))
  stock.mockResolvedValue(ids.filter((id) => id !== waiting).map((id) => at(id, 1, { atCargo: 5 })))
}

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
// Со всеми группами: «У клиента» и «Отклонено» при открытии свёрнуты.
async function openAll() {
  const actor = await open()
  for (const title of ['У клиента', 'Отклонено']) await actor.click(group(title))
  return actor
}

const address = () => window.location.pathname + window.location.search
// Полоса «Где товар».
const segments = () => within(screen.getByRole('group', { name: 'Где товар' })).getAllByRole('button')
const segment = (title: string) => segments().find((one) => one.querySelector('.mkl-place-title')?.textContent === title) as HTMLElement
const chosen = () => segments().filter((one) => one.getAttribute('aria-pressed') === 'true').map((one) => one.querySelector('.mkl-place-title')?.textContent)
const sub = (title: string) => segment(title).querySelector('.mkl-place-sub')?.textContent
// Группы списка: заголовок и число заказов; свёрнутая — с пометкой.
const heads = () => [...document.querySelectorAll('tr.mkl-group')]
const groups = () => heads().map((one) => `${one.querySelector('button')?.textContent}: ${one.querySelector('.count')?.textContent}${one.querySelector('button')?.getAttribute('aria-expanded') === 'true' ? '' : ' (свёрнута)'}`)
const group = (title: string) => heads().map((one) => one.querySelector('button') as HTMLButtonElement).find((one) => one.textContent === title) as HTMLButtonElement
const TAKE = 'Ждут приёмки', STOCK = 'На складе — можно отправить импортёру', WAY = 'В пути к импортёру'
// Номера накладных — с неразрывным пробелом после «№»; здесь — с обычным.
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u00A0/g, ' ')
const names = () => [...document.querySelectorAll('.mkl-table .mkl-name')].map((one) => plain(one.textContent))
const numbers = () => [...document.querySelectorAll('tbody td.mkl-num-col')].map((one) => one.textContent)
const link = (name: string) => screen.getByRole('link', { name: (text) => plain(text) === name })
const row = (name: string) => link(name).closest('tr') as HTMLTableRowElement
const cell = (name: string, column: string) => row(name).querySelector(`td.mkl-${column}-col`) as HTMLElement
const subs = (name: string) => [...row(name).querySelectorAll('.mkl-sub')].map((one) => plain(one.textContent))
// «На этом шаге»: дни и пояснение — текст и класс; дней нет — null.
const step = (name: string) => [cell(name, 'step').querySelector('b'), cell(name, 'step').querySelector('span')].map((one) => one && [one.textContent, one.className])
const actions = () => [...document.querySelectorAll('.mkl-act')].map((one) => plain(one.getAttribute('aria-label')))
// Раскрытый заказ: кнопка, путь и строки (ячейки, у «Где сейчас» — плашки и пояснения через « | »).
const opener = (bills: string) => button(`Строки заказа: ${bills}`)
const path = (index = 0) => within(screen.getAllByRole('list', { name: 'Путь заказа' })[index]).getAllByRole('listitem').map((one) => {
  const chip = one.querySelector('.chip') as HTMLElement, time = chip.querySelector('time')
  return [chip.firstChild?.textContent, time?.textContent, chip.className]
})
const lines = (bills: string) => [...screen.getByRole('table', { name: (text) => plain(text) === `Строки заказа: ${bills}` }).querySelectorAll(':scope > tbody > tr')].map((one) =>
  [...one.querySelectorAll('td')].map((td) => td.className === 'mkl-line-where' ? [...td.querySelectorAll('span')].map((span) => span.textContent).join(' | ') : td.textContent))
const shown = () => screen.getByText(/^Показано/).textContent
const pager = () => within(screen.getByRole('navigation', { name: 'Страницы' }))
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

describe('CargoOrders: полоса «Где товар»', () => {
  const view = () => segments().map((one) => [...one.querySelectorAll('.mkl-place-title, .mkl-place-codes, .mkl-place-sub')].map((part) => part.textContent))

  it('пять мест: коды — там, где лежат (и у заказа из другой группы), заказы — по группам; ход логиста — у первых двух', async () => {
    await open()
    expect(view()).toEqual([
      ['Едет к вам', '90 кодов', '1 заказ ждёт приёмки'], ['У вас на складе', '60 кодов', '1 заказ можно отправить'], ['В пути к импортёру', '15 кодов', '1 заказ'],
      ['У импортёра', '0 кодов', 'нет заказов'], ['У клиента', '15 кодов', '1 заказ передан полностью'],
    ])
    expect(segments().map((one) => one.classList.contains('mine'))).toEqual([true, true, false, false, false])
    expect(document.querySelector('.mkl-place-sub.warn')).toBeNull()
    expect(chosen()).toEqual([])
  })

  it('импортёр не принимает 3 дня — жёлтая строка; тысячи — с пробелом', async () => {
    stock.mockResolvedValue([...stockList().filter((one) => one.fileId === 2), at(5, 1, { atCargo: 12480 }), at(3, 1, { sent: 1, sentAt: '2026-12-18T23:00:00', sentSince: '2026-12-18T23:00:00' })])
    await open()
    expect(view().slice(1, 3)).toEqual([['У вас на складе', '12 480 кодов', '1 заказ можно отправить'], ['В пути к импортёру', '1 код', '1 заказ · не принят 3 дня']])
    expect([...document.querySelectorAll('.mkl-place-sub.warn')].map((one) => one.textContent)).toEqual(['1 заказ · не принят 3 дня'])
  })

  it('нажатие оставляет заказы с кодами в этом месте, каждый в своей группе (свёрнутую раскрывает), повторное — возвращает все; место — в адресе', async () => {
    const actor = await open()
    await actor.click(segment('У клиента'))
    expect([address(), chosen(), groups(), names()]).toEqual(['/marking?place=client', ['У клиента'], ['У клиента: 1'], ['№ 81']])
    expect(group('У клиента').disabled).toBe(true)
    // У «кед» одна строка на складе, а две ждут приёмки: заказ виден и здесь, в своей группе.
    await actor.click(segment('У вас на складе'))
    expect([address(), chosen(), groups(), names()]).toEqual(['/marking?place=stock', ['У вас на складе'], [`${TAKE}: 1`, `${STOCK}: 1`], ['№ 86, № 83', '№ 85']])
    // Числа полосы — по всем заказам, а не по выбранному месту.
    expect(sub('Едет к вам')).toBe('1 заказ ждёт приёмки')
    await actor.click(segment('У вас на складе'))
    expect([address(), chosen(), names()]).toEqual(['/marking', [], ['№ 86, № 83', '№ 85', '№ 82']])
    expect(groups().slice(-2)).toEqual(['У клиента: 1 (свёрнута)', 'Отклонено: 1 (свёрнута)'])
    expect(group(TAKE).disabled).toBe(false)
  })

  it('место и поиск — в адресе: после обновления страницы те же', async () => {
    const actor = await open()
    expect(address()).toBe('/marking')
    await actor.click(segment('В пути к импортёру'))
    await actor.type(search(), '82')
    expect(address()).toBe('/marking?place=way&q=82')
    cleanup()

    await open()
    expect([chosen(), names()]).toEqual([['В пути к импортёру'], ['№ 82']])
    expect((search() as HTMLInputElement).value).toBe('82')
  })

  it.each(['?place=rejected', '?place=foo', '?tab=gone'])('%s — не место: видны все группы', async (query) => {
    window.history.replaceState(null, '', `/marking${query}`)
    await open()
    expect([chosen(), names(), heads().length]).toEqual([[], ['№ 86, № 83', '№ 85', '№ 82'], 5])
    expect(group(TAKE).disabled).toBe(false)
  })

  it('страница из адреса (?page=2) открывается после обновления; смена места убирает её из адреса', async () => {
    manyOrders()
    const actor = await open()
    await actor.click(pager().getByRole('button', { name: '2' }))
    expect(address()).toBe('/marking?page=2')
    cleanup()

    const again = await open()
    expect(names()).toHaveLength(2)
    await again.click(segment('У вас на складе'))
    expect(address()).toBe('/marking?place=stock')
    expect(names()).toHaveLength(25)
  })

  it('в месте нет кодов — оно не выбирается, а из адреса убирается само (поиск остаётся); передач нет вовсе — «Передач от клиентов пока нет» на всю ширину', async () => {
    const actor = await open()
    const all = names()
    await actor.click(segment('У импортёра'))
    expect([address(), chosen(), names()]).toEqual(['/marking', [], all])
    cleanup()

    window.history.replaceState(null, '', '/marking?place=importer&q=8')
    await open()
    await waitFor(() => expect(address()).toBe('/marking?q=8'))
    expect(chosen()).toEqual([])
    cleanup()

    window.history.replaceState(null, '', '/marking')
    files.mockResolvedValue([]); shipments.mockResolvedValue([]); stock.mockResolvedValue([])
    await open()
    expect(screen.getByText('Передач от клиентов пока нет').closest('td')?.colSpan).toBe(12)
    expect(segments().map((one) => one.querySelector('.mkl-place-sub')?.textContent)).toEqual(Array(5).fill('нет заказов'))
    expect(document.querySelector('.mkl-place.mine')).toBeNull()
  })
})

describe('CargoOrders: группы', () => {
  it('по порядку цепочки, с числом заказов; «У клиента» и «Отклонено» свёрнуты; заметное число — где ход логиста', async () => {
    await open()
    expect(groups()).toEqual([`${TAKE}: 1`, `${STOCK}: 1`, `${WAY}: 1`, 'У клиента: 1 (свёрнута)', 'Отклонено: 1 (свёрнута)'])
    expect(heads().map((one) => one.querySelector('.count')?.className)).toEqual(['count warn', 'count warn', 'count', 'count', 'count'])
    expect([names(), numbers(), shown()]).toEqual([['№ 86, № 83', '№ 85', '№ 82'], ['1', '2', '3'], 'Показано 3 из 5'])
  })

  it('нажатие на заголовок сворачивает и разворачивает; № — только по открытым строкам; адрес тот же', async () => {
    const actor = await open()
    await actor.click(group(STOCK))
    expect([groups()[1], names(), numbers(), shown()]).toEqual([`${STOCK}: 1 (свёрнута)`, ['№ 86, № 83', '№ 82'], ['1', '2'], 'Показано 2 из 5'])
    await actor.click(group('Отклонено'))
    expect([names(), numbers()]).toEqual([['№ 86, № 83', '№ 82', '№ 84'], ['1', '2', '3']])
    await actor.click(group(STOCK))
    expect([names(), numbers(), shown()]).toEqual([['№ 86, № 83', '№ 85', '№ 82', '№ 84'], ['1', '2', '3', '4'], 'Показано 4 из 5'])
    for (const title of [TAKE, STOCK, WAY, 'Отклонено']) await actor.click(group(title))
    expect([heads().length, names(), shown()]).toEqual([5, [], 'Показано 0 из 5'])
    expect(address()).toBe('/marking')
  })

  it('больше 25 заказов — страницы: старый ждущий — на первой, № сквозной, заголовок группы повторяется; поиск возвращает на первую', async () => {
    // Новые сверху; ждёт только самый старый (№ 101).
    manyOrders(101)
    const actor = await open()
    expect(names()).toHaveLength(25)
    expect(names().slice(0, 2)).toEqual(['№ 101', '№ 127'])
    expect([groups(), shown()]).toEqual([[`${TAKE}: 1`, `${STOCK}: 26`], 'Показано 25 из 27'])

    await actor.click(pager().getByRole('button', { name: '2' }))
    expect([groups(), names(), numbers(), shown()]).toEqual([[`${STOCK}: 26`], ['№ 103', '№ 102'], ['26', '27'], 'Показано 2 из 27'])
    await actor.type(search(), 'семин')
    expect(pager().getByRole('button', { name: '1' }).getAttribute('aria-current')).toBe('page')
    expect(names()).toHaveLength(25)

    await actor.click(pager().getByRole('button', { name: 'Следующая страница' }))
    expect(names()).toHaveLength(2)
  })

  it('свернули группу — страниц столько, сколько нужно открытым строкам', async () => {
    manyOrders(101)
    const actor = await open()
    await actor.click(pager().getByRole('button', { name: '2' }))
    await actor.click(group(STOCK))
    expect([groups(), names(), shown()]).toEqual([[`${TAKE}: 1`, `${STOCK}: 26 (свёрнута)`], ['№ 101'], 'Показано 1 из 27'])
    expect(pager().queryByRole('button', { name: '2' })).toBeNull()
  })

  it('раскрытая группа начинается на следующей странице — открывается она; свернули — снова первая', async () => {
    manyOrders()
    // 25 заказов на складе заняли страницу, ещё два — у клиента (группа свёрнута, заголовок внизу страницы).
    stock.mockResolvedValue(Array.from({ length: 27 }, (_, index) => 127 - index).map((id) => at(id, 1, id > 102 ? { atCargo: 5 } : { accepted: 5, circulated: 5, handed: 5 })))
    const actor = await open()
    expect([groups(), shown()]).toEqual([[`${STOCK}: 25`, 'У клиента: 2 (свёрнута)'], 'Показано 25 из 27'])
    await actor.click(group('У клиента'))
    expect([address(), groups(), names(), numbers()]).toEqual(['/marking?page=2', ['У клиента: 2'], ['№ 102', '№ 101'], ['26', '27']])
    await actor.click(group('У клиента'))
    expect([address(), groups()]).toEqual(['/marking', [`${STOCK}: 25`, 'У клиента: 2 (свёрнута)']])
  })
})

describe('CargoOrders: таблица', () => {
  it('столбцы и подпись поиска; создания, подзаголовка и столбца статуса нет', async () => {
    await openAll()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Маркировки')
    expect(screen.getAllByRole('columnheader').map((one) => one.getAttribute('aria-label') ?? one.textContent?.replace(/\u00AD/g, '')))
      .toEqual(['Строки заказа', '№', 'Клиент', 'Накладная', 'Кодов', 'Импортёр', 'Принято', 'У импортёра', 'Введено в оборот', 'У клиента', 'На этом шаге', 'Действие'])
    expect(names()).toEqual(['№ 86, № 83', '№ 85', '№ 82', '№ 81', '№ 84'])
    expect(search().getAttribute('placeholder')).toBe('Клиент, накладная или коробка')
    expect(screen.queryByText(/m-ark\.asia/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Создать заказ|Удалить/ })).toBeNull()
  })

  it('клиент — из заказа (нет — «—»), отправитель — у накладной; заголовок — накладные, под ним отправитель, строки и дата верхней накладной', async () => {
    await openAll()
    expect(['№ 86, № 83', '№ 81', '№ 84'].map((name) => cell(name, 'client').textContent)).toEqual(['ИП Сёмин', '—', 'Ким'])
    expect(subs('№ 86, № 83')).toEqual(['от KNR', '3 строки · 16.12, 08:05'])
    expect(subs('№ 85')).toEqual(['2 строки · 15.12, 08:05'])
    expect(subs('№ 84')).toEqual(['от KNR', '1 строка · 14.12, 08:05'])
  })

  it('«Кодов» — всего в заказе, у отклонённого целиком — в отклонённых строках; «Импортёр» — кому отправили или кто принял, нет — «—»', async () => {
    await openAll()
    expect(names().map((name) => [cell(name, 'codes').textContent, cell(name, 'importer').textContent]))
      .toEqual([['100', '—'], ['50', '—'], ['15', 'ТОО Импорт'], ['15', 'Ли Импорт'], ['64', '—']])
    cleanup()
    stock.mockResolvedValue([at(5, 1, { atCargo: 1000, sent: 200, sentTo: 'ТОО Импорт' }), at(5, 2, { accepted: 34, acceptedBy: 'Ли Импорт' })])
    await open()
    expect([cell('№ 85', 'codes').textContent, cell('№ 85', 'importer').textContent]).toEqual(['1 234', 'ТОО Импорт, Ли Импорт'])
  })

  it('под импортёром — номера накладных ему: и ждущие, и принятые; заказ находится по такому номеру', async () => {
    stock.mockResolvedValue([at(5, 1, { sent: 30, sentTo: 'ТОО Импорт', sentBills: '20588' }), at(5, 2, { accepted: 20, acceptedBy: 'Ли Импорт', acceptedBills: '20101' }), at(3, 1, { sent: 15, sentTo: 'ТОО Импорт', sentBills: '20588' }), at(4, 3, { atCargo: 10 })])
    const actor = await open()
    const importerSubs = (name: string) => [...cell(name, 'importer').querySelectorAll('.mkl-sub')].map((one) => one.textContent)
    expect(['№ 85', '№ 82', '№ 86, № 83'].map(importerSubs)).toEqual([['накладные № 20588, 20101'], ['накладная № 20588'], []])

    await actor.type(screen.getByRole('searchbox'), '20101')
    await waitFor(() => expect(names()).toEqual(['№ 85']))
  })

  it('«На этом шаге» — сколько дней стоит (от 3 — заметно) и что с заказом; у клиента и отклонённого дней нет', async () => {
    await openAll()
    expect(names().map(step)).toEqual([
      [['5 дней', 'mkl-days slow'], ['ждут 2 строки из 3', 'mkl-step-note']], [['6 дней', 'mkl-days slow'], ['принято полностью', 'mkl-step-note']],
      [['1 день', 'mkl-days'], ['импортёр ещё не принял', 'mkl-step-note']], [null, ['передано 18.12', 'mkl-step-note']], [null, [REASON, 'mkl-step-note error']],
    ])
  })

  it('приехало не всё — «На этом шаге» красным, сколько коробок', async () => {
    shipments.mockResolvedValue([bill(85, 'accepted', 'ТОО Алтын', [item(5, 1, 30, 'accepted', { missing: 10, missingBoxes: ['15271-004-001'], decidedAt: '2026-12-21T09:00:00' }), item(5, 2, 20, 'accepted', { decidedAt: '2026-12-21T09:00:00' })])])
    await open()
    expect(step('№ 85')).toEqual([['сегодня', 'mkl-days'], ['не приехала 1 коробка', 'mkl-step-note error']])
  })

  it('вернул импортёр — сколько строк, красным, и заказ снова можно отправить', async () => {
    const returned = { boxes: null, count: 15, note: 'Брак', bySystem: false, at: '2026-12-21T10:00:00' }
    stock.mockResolvedValue([at(3, 1, { atCargo: 15, returned }), at(5, 1, { atCargo: 30, returned: { ...returned, count: 5, at: '' } }), at(5, 2, { atCargo: 20 })])
    await open()
    expect([step('№ 82')[0], step('№ 82')[1], step('№ 85')[1]]).toEqual([['сегодня', 'mkl-days'], ['вернул импортёр: 1 строка', 'mkl-step-note error'], ['вернул импортёр: 1 строка', 'mkl-step-note error']])
    expect(button('Отправить заказ: накладная № 82')).toBeTruthy()
  })

  it('накладных больше трёх — первые три «и ещё N», все — подсказкой', async () => {
    shipments.mockResolvedValue([90, 89, 88, 87, 86].map((id, index) => bill(id, 'accepted', 'Alina', [item(3, index + 1, 5, 'accepted')])))
    await open()
    expect(plain(link('№ 90, № 89, № 88 и ещё 2').getAttribute('data-tip'))).toBe('№ 90, № 89, № 88, № 87, № 86')
  })

  it('накладных у заказа нет — «Без накладной»', async () => {
    files.mockResolvedValue([file(5, 'ТОО Алтын', 2)]); shipments.mockResolvedValue([])
    await open()
    expect([names(), actions(), subs('Без накладной')]).toEqual([['Без накладной'], ['Отправить заказ: без накладной'], ['2 строки · 10.12, 09:15']])
    expect(link('Без накладной').getAttribute('href')).toBe('/marking/5')
  })

  it('имени файла нет ни в тексте, ни в подсказках и подписях — и в раскрытых заказах', async () => {
    const actor = await openAll()
    expect(names()).toHaveLength(5)
    for (const one of screen.getAllByRole('button', { name: /^Строки заказа/ })) await actor.click(one)
    expect(document.querySelectorAll('tr.mkl-details')).toHaveLength(5)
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

  it('часть строк заказа ждёт приёмки — по месту «У вас на складе» он виден (коды там), но в «Ждут приёмки» и с «Принять»; приняли остальные — «Отправить»', async () => {
    window.history.replaceState(null, '', '/marking?place=stock')
    await open()
    expect([groups(), names(), actions()]).toEqual([[`${TAKE}: 1`, `${STOCK}: 1`], ['№ 86, № 83', '№ 85'], ['Принять заказ: накладные № 86, № 83', 'Отправить заказ: накладная № 85']])
    cleanup()

    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await open()
    expect(actions()).toEqual(['Отправить заказ: накладная № 85', 'Отправить заказ: накладные № 86, № 83'])
  })

  it('строки заказа в разных местах — он всё равно один, в самой ранней группе, с одной кнопкой и одной жёлтой ячейкой', async () => {
    // У «кед» ещё и коды у импортёра и отклонённая строка, у «туфель» — часть кодов ждёт импортёра.
    shipments.mockResolvedValue([bill(87, 'rejected', 'KNR', [item(4, 4, 5, 'rejected')]), ...billList()])
    stock.mockResolvedValue([at(5, 1, { atCargo: 10, sent: 20 }), at(4, 3, { atCargo: 5, accepted: 5 }), ...stockList().filter((one) => one.fileId < 4)])
    const actor = await open()
    // Номера жёлтых этапов у каждой строки таблицы.
    const mine = () => names().map((name) => [...row(name).querySelectorAll('td.mkl-stage-col')].flatMap((one, index) => one.classList.contains('mkl-stage-mine') ? [index] : []))
    expect([names(), mine()]).toEqual([['№ 87, № 86, № 83', '№ 85', '№ 82'], [[0], [1], []]])
    expect(actions()).toEqual(['Принять заказ: накладные № 87, № 86, № 83', 'Отправить заказ: накладная № 85'])
    await actor.click(segment('Едет к вам'))
    expect([names(), mine(), actions()]).toEqual([['№ 87, № 86, № 83'], [[0]], ['Принять заказ: накладные № 87, № 86, № 83']])
    await actor.click(segment('У вас на складе'))
    expect([names(), mine(), actions()]).toEqual([['№ 87, № 86, № 83', '№ 85'], [[0], [1]], ['Принять заказ: накладные № 87, № 86, № 83', 'Отправить заказ: накладная № 85']])
    // Их коды в пути и у импортёра полоса считает — и по этим местам заказы видны, каждый в своей группе и со своей кнопкой.
    for (const [title, codes, orders, buttons] of [
      ['В пути к импортёру', '35 кодов', ['№ 85', '№ 82'], ['Отправить заказ: накладная № 85']],
      ['У импортёра', '5 кодов', ['№ 87, № 86, № 83'], ['Принять заказ: накладные № 87, № 86, № 83']],
    ] as const) {
      await actor.click(segment(title))
      expect([segment(title).querySelector('.mkl-place-codes')?.textContent, names(), actions()]).toEqual([codes, orders, buttons])
    }
    // Коды места есть только у заказов других групп — подпись не «нет заказов».
    expect([sub('У импортёра'), segment('У импортёра').classList.contains('mine')]).toEqual(['в 1 заказе', false])
  })
})

describe('CargoOrders: раскрытый заказ', () => {
  it('кнопка раскрывает путь и строки, а заказ не открывает; повторно — сворачивает', async () => {
    const actor = await open()
    const toggle = opener('накладные № 86, № 83')
    expect([toggle.getAttribute('aria-expanded'), document.querySelector('tr.mkl-details')]).toEqual(['false', null])
    await actor.click(toggle)
    expect([address(), toggle.getAttribute('aria-expanded')]).toEqual(['/marking', 'true'])
    expect(path()).toEqual([['Ждёт приёмки: 2', '16.12, 08:05', 'chip warn'], ['Принято вами: 1', '13.12, 20:00', 'chip']])
    expect(lines('накладные № 86, № 83')).toEqual([
      ['1', 'K23-08', 'Товар 1', '15271-003', '60', 'Ждёт приёмки', '16.12, 08:05'],
      ['2', '—', 'Товар 2', '—', '30', 'Ждёт приёмки', '16.12, 08:05'],
      ['3', '—', 'Товар 3', '—', '10', 'У вас на складе', '13.12, 20:00'],
    ])
    expect(document.querySelector('.mkl-line-where .badge')?.className).toBe('badge warn')
    await actor.click(toggle)
    expect([address(), toggle.getAttribute('aria-expanded'), document.querySelector('tr.mkl-details')]).toEqual(['/marking', 'false', null])
  })

  it('раскрыть можно несколько; щелчок рядом с кнопкой и внутри раскрытого заказ не открывает', async () => {
    const actor = await openAll()
    await actor.click(opener('накладная № 81'))
    await actor.click(opener('накладная № 84'))
    expect(path(0)).toEqual([['Принято вами', '11.12, 20:00', 'chip'], ['Отправлено импортёру', '12.12, 10:00', 'chip'], ['Импортёр принял: 1', '13.12, 10:00', 'chip'],
      ['Введено в оборот: 1', '15.12, 10:00', 'chip'], ['У клиента: 1', '18.12, 10:00', 'chip']])
    expect(path(1)).toEqual([['Отклонено вами: 1', '14.12, 20:00', 'chip error']])
    expect(lines('накладная № 81')).toEqual([['1', '—', 'Товар 1', '—', '15', 'У клиента', '18.12, 10:00']])
    expect(lines('накладная № 84')).toEqual([['1', '—', 'Товар 1', '—', '64', `Отклонено | ${REASON}`, '14.12, 20:00']])
    await actor.click(cell('№ 81', 'open'))
    await actor.click(screen.getAllByText('Где сейчас')[0])
    expect([address(), document.querySelectorAll('tr.mkl-details').length]).toEqual(['/marking', 2])
  })

  it('строка разделена между местами — у каждого места число кодов и пояснение', async () => {
    stock.mockResolvedValue([at(5, 1, { atCargo: 4, accepted: 26, acceptedAt: '2026-12-17T10:00:00', returned: { boxes: null, count: 4, note: 'Брак', bySystem: false, at: '2026-12-19T10:00:00' } }),
      at(5, 2, { atCargo: 5, sent: 15, sentTo: 'ТОО Импорт', sentAt: '2026-12-20T10:00:00', sentSince: '2026-12-20T10:00:00' })])
    const actor = await open()
    await actor.click(opener('накладная № 85'))
    expect(lines('накладная № 85').map((cells) => cells.slice(-3))).toEqual([
      ['30', 'Вернул импортёр: 4 | у вас на складе · Брак | У импортёра: 26', '19.12, 10:00'], ['20', 'У вас на складе: 5 | В пути к импортёру: 15 | ТОО Импорт', '15.12, 20:00'],
    ])
    expect(document.querySelector('.mkl-line-where .badge')?.className).toBe('badge error')
    expect(document.querySelector('.mkl-line-where .mkl-step-note')?.className).toBe('mkl-step-note error')
  })

  it.each([['накладные № 86, № 83', '/marking/4'], ['накладная № 84', '/marking/acceptance?id=84']])('«Открыть заказ» (%s) — %s', async (bills, href) => {
    const actor = await openAll()
    await actor.click(opener(bills))
    await actor.click(link('Открыть заказ'))
    expect(address()).toBe(href)
  })
})

describe('CargoOrders: поиск', () => {
  it.each([
    ['номер накладной', '№ 86', ['№ 86, № 83']], ['код коробок строки', '15271-003', ['№ 86, № 83']], ['код одной коробки', '15271-003-002', ['№ 86, № 83']],
    ['артикул', 'k23-08', ['№ 86, № 83']], ['клиент, «е» вместо «ё»', 'семин', ['№ 86, № 83']], ['отправитель — и в свёрнутой группе', 'knr', ['№ 86, № 83', '№ 84']], ['файл', 'САПОГИ', ['№ 82']],
  ])('%s — «%s»', async (_, query, found) => {
    const actor = await open()
    await actor.type(search(), query)
    expect(names()).toEqual(found)
  })

  it('раскрывает свёрнутую группу с найденным заказом; поиск стёрли — она снова свёрнута', async () => {
    const actor = await open()
    await actor.type(search(), '№ 81')
    expect([groups(), names(), numbers(), shown()]).toEqual([['У клиента: 1'], ['№ 81'], ['1'], 'Показано 1 из 1'])
    expect(group('У клиента').disabled).toBe(true)
    await actor.clear(search())
    expect([address(), groups()[3], names()]).toEqual(['/marking', 'У клиента: 1 (свёрнута)', ['№ 86, № 83', '№ 85', '№ 82']])
  })

  it('действует внутри выбранного места; ничего не нашлось — «Ничего не найдено…»', async () => {
    const actor = await open()
    await actor.click(segment('Едет к вам'))
    await actor.type(search(), '15271-004')
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    await actor.click(segment('Едет к вам'))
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
      expect(address()).toBe('/marking')
      await actor.click(dialog().getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      await actor.click(button(name).closest('td') as HTMLElement)
      expect(address()).toBe('/marking')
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
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it.each([['заказы', files], ['накладные', shipments], ['склад', stock]])('не пришли %s — ошибка без таблицы, «Повторить» загружает снова', async (_, api) => {
    api.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await open()
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect(screen.queryByRole('table')).toBeNull()
    await actor.click(button('Повторить'))
    expect(await screen.findByRole('table')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(names()).toEqual(['№ 86, № 83', '№ 85', '№ 82'])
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

  it('«Принять» → окно накладной → тост → «Отправить импортёру» → отправка всего, что у логиста; опустевшее место снимается само', async () => {
    const actor = await open()
    await actor.click(segment('Едет к вам'))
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
    // Принимать больше нечего: место опустело — выбор снят и из адреса убран, видны все заказы.
    await waitFor(() => expect(address()).toBe('/marking'))
    expect([chosen(), sub('Едет к вам')]).toEqual([[], 'нет заказов'])
    expect(names()).toContain('№ 86, № 83')

    await actor.click(within(toast).getByRole('button', { name: 'Отправить импортёру' }))
    expect(screen.getByRole('dialog', { name: 'Отправить импортёру' })).toBeTruthy()
    expect(screen.queryByText('Накладная № 86 принята')).toBeNull()
    await actor.click(await importer())
    expect(dialog().getByText('Отправятся 3 строки (100 кодов)')).toBeTruthy()
    stock.mockResolvedValue([...stockList().filter((one) => one.fileId !== 4), ...[1, 2, 3].map((sourceRow) => at(4, sourceRow, { sent: 10, sentTo: 'ТОО Импорт', sentAt: '2026-12-21T12:00:00', sentSince: '2026-12-21T12:00:00' }))])
    await actor.click(dialog().getByRole('button', { name: 'Отправить' }))

    expect(await screen.findByText('Отправлено импортёру', { selector: '.toast-body' })).toBeTruthy()
    expect(send.mock.calls).toEqual([[9, [ref(1, 60), ref(2, 30), ref(3, 10)], expect.stringMatching(/.{16,}/)]])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chosen()).toEqual([])
    await actor.click(segment('В пути к импортёру'))
    expect(names()).toEqual(['№ 86, № 83', '№ 82'])
    expect(step('№ 86, № 83')).toEqual([['сегодня', 'mkl-days'], ['импортёр ещё не принял', 'mkl-step-note']])
    expect(address()).toBe('/marking?place=way')
  })

  it('не приехало ничего — накладная отклонена с причиной; тост не зовёт отправлять, хотя у логиста есть коды этого заказа', async () => {
    const actor = await open()
    await openAccept(actor)
    await actor.click(dialog().getByRole('checkbox', { name: 'Все коробки в таблице' }))
    shipments.mockResolvedValue(billList().map((one): Shipment => one.id === 86 ? { ...one, status: 'rejected', items: one.items.map((line) => ({ ...line, status: 'rejected' })) } : one))
    await actor.click(dialog().getByRole('button', { name: 'Отклонить накладную' }))

    const toast = (await screen.findByText('Накладная № 86 отклонена')).closest('.toast') as HTMLElement
    expect(reject.mock.calls).toEqual([[86, 'Не приехала', [ref(1, 60), ref(2, 30)]]])
    expect(accept).not.toHaveBeenCalled()
    expect(within(toast).queryByRole('button', { name: 'Отправить импортёру' })).toBeNull()
    // Ждать больше нечего: заказ — на складе с одной принятой строкой, отказ виден в его пути.
    expect([groups()[0], names()]).toEqual([`${STOCK}: 2`, ['№ 85', '№ 86, № 83', '№ 82']])
    expect(step('№ 86, № 83')[1]).toEqual(['на складе 1 строка из 3', 'mkl-step-note'])
    await actor.click(opener('накладные № 86, № 83'))
    expect(path().map(([label]) => label)).toEqual(['Принято вами: 1', 'Отклонено вами: 2'])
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
    expect([sub('Едет к вам'), groups()[0]]).toEqual(['нет заказов', `${STOCK}: 2`])
  })

  it('приняли, а перечитать не удалось — прежний список остаётся, над ним ошибка и «Повторить»', async () => {
    const actor = await open()
    await openAccept(actor)
    shipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    await actor.click(dialog().getByRole('button', { name: 'Принять 3 коробки' }))

    expect(await screen.findByText('Накладная № 86 принята')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect([sub('Едет к вам'), names()]).toEqual(['1 заказ ждёт приёмки', ['№ 86, № 83', '№ 85', '№ 82']])

    shipments.mockResolvedValue(acceptedBills()); stock.mockResolvedValue(acceptedStock())
    await actor.click(button('Повторить'))
    await waitFor(() => expect(sub('Едет к вам')).toBe('нет заказов'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('409 без остатков (коды уже не у него) — ошибка в окне, заказы, накладные и склад перечитаны', async () => {
    shipments.mockResolvedValue(billList().slice(1))
    const actor = await open()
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

// Уведомление из колокольчика ведёт на уже открытый список (navigate с refresh): решения импортёра в прежнем списке ещё нет.
describe('CargoOrders: открыть заново', () => {
  it('переход с refresh на тот же адрес — список перечитывается без «Загружаем…»; без refresh — нет', async () => {
    await open()
    expect(files).toHaveBeenCalledTimes(1)

    act(() => navigate('/marking', { search: true }))
    expect(files).toHaveBeenCalledTimes(1)

    act(() => navigate('/marking', { search: true, refresh: true }))
    expect(screen.queryByText('Загружаем…')).toBeNull()
    await waitFor(() => expect(files).toHaveBeenCalledTimes(2))
    for (const api of [shipments, stock]) expect(api).toHaveBeenCalledTimes(2)
  })
})
