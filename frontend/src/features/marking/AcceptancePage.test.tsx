// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Employee, employeesApi } from '@/features/employees/employeesApi'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptancePage } from './AcceptancePage'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { BillProgress, ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'
import { CirculationDetails, HandoverDetails, ImporterOperation, importerStockApi } from './importerStockApi'
import { markingApi } from './markingApi'
import { createdText } from './MarkingListPage'
import { BillRows, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// «Приёмка»: импортёру — накладные от логистики, клиенту — от импортёра; таблица и подробности (?id=); логисту — только подробности. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn(), undo: vi.fn() } }))
vi.mock('./importerStockApi', () => ({ importerStockApi: { circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('./markingApi', () => ({ markingApi: { clients: vi.fn() } }))
vi.mock('@/features/employees/employeesApi', () => ({ employeesApi: { list: vi.fn() } }))
vi.mock('./clientShipmentsApi', () => ({ clientShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), undo: vi.fn(), reject: vi.fn(), recall: vi.fn() } }))
vi.mock('./shipmentsApi', async (importOriginal) => ({ ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { shipments: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const importerShipments = vi.mocked(importerShipmentsApi.shipments)
const shipments = importerShipments
const boxes = vi.mocked(importerShipmentsApi.boxes)
const billRows = vi.mocked(importerShipmentsApi.rows)
const accept = vi.mocked(importerShipmentsApi.accept)
const reject = vi.mocked(importerShipmentsApi.reject)
const undo = vi.mocked(importerShipmentsApi.undo)
const circulate = vi.mocked(importerStockApi.circulate)
const handOver = vi.mocked(importerStockApi.handOver)
const operation: ImporterOperation = { id: 1, kind: 'handover', codeCount: 180, createdAt: '', items: [] }

const LONG = '广州鞋业-2026冬季女鞋订单-最终版-客户确认(3).xlsx'
const NAMES: Record<number, string> = { 1: 'Детская обувь, партия 1.xlsx', 3: '999-202782销售单(1).xlsx', 4: LONG, 5: 'Зима женская, дозаказ.xlsx', 6: '999-202641销售单.xlsx' }
const REASON = 'Не тот рейс, отправьте после 20 декабря'

const item = (fileId: number, sourceRow: number, count: number, extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId, fileName: NAMES[fileId], sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count, ...extra })
const shipment = (id: number, status: ImporterShipment['status'], cargoName: string, createdAt: string, items: ShipmentItem[], extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
  id, status, note: '', rejectedBySystem: false, cargoId: 7, cargoName, cargoDeleted: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false,
  codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt, decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items, ...extra,
})
const boot = { name: 'Ботинки', article: 'H-2206-1', sizes: '36-1, 37-2' }
// Новые сверху: две ждут, две отклонены, две приняты.
const list = (): ImporterShipment[] => [
  shipment(7, 'sent', 'Урумчи Логистик', '2026-12-13T08:00:00Z', [item(5, 1, 180)]),
  shipment(6, 'sent', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(3, 1, 10)]),
  shipment(5, 'rejected', 'Урумчи Логистик', '2026-12-11T08:00:00Z', [item(4, 1, 64)], { note: REASON }),
  shipment(4, 'accepted', 'Урумчи Логистик', '2026-12-05T08:00:00Z', [item(3, 1, 60, boot), item(3, 2, 5, boot), item(4, 1, 96)]),
  shipment(3, 'accepted', 'Урумчи Логистик', '2026-11-20T08:00:00Z', [item(6, 1, 620)]),
  shipment(2, 'rejected', 'Хоргос Карго', '2026-11-18T08:00:00Z', [item(6, 1, 620)], { note: 'Не успеваем, отправьте другому импортёру' }),
]

beforeEach(() => {
  vi.resetAllMocks()
  // Даты этого года — без года: «сегодня» закреплено.
  vi.setSystemTime(new Date(2026, 11, 21, 12))
  shipments.mockResolvedValue(list())
  billRows.mockResolvedValue({ fields: [], rows: [] })
  vi.mocked(clientShipmentsApi.rows).mockResolvedValue({ fields: [], rows: [] })
  vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([])
  vi.mocked(markingApi.clients).mockResolvedValue([])
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const importer: User = { id: 9, name: 'ТОО Импорт', email: 'importer@example.com', role: 'importer' }
const address = () => window.location.pathname + window.location.search

async function openAt(path: string, user = importer) {
  window.history.replaceState(null, '', path)
  const actor = userEvent.setup()
  render(<ConfirmProvider><AcceptancePage user={user} onLogout={() => {}} /></ConfirmProvider>)
  await waitFor(() => expect(screen.queryByText('Загружаем…')).toBeNull())
  return actor
}

const table = () => screen.getByRole('table', { name: 'Накладные' })
// Строки накладных — без заголовков групп и раскрытых подробностей импортёра.
const bodyRows = () => [...table().querySelectorAll<HTMLElement>(':scope > tbody > tr')].filter((one) => one.querySelector('.mkl-name'))
// Номер накладной — из ссылки «№ 7».
const numberOf = (row: HTMLElement) => row.querySelector('.mkl-name')?.textContent?.replace(/^№ /, '')
const numbers = () => bodyRows().map(numberOf)
const rowOf = (id: number) => bodyRows().find((one) => numberOf(one) === String(id)) as HTMLElement
const badge = (id: number) => rowOf(id).querySelector('.mkl-state-col .badge')?.textContent
// Пояснение под статусом и ячейки этапов строки: «число процент», жёлтая (шаг получателя) — с « — ваш ход».
const note = (id: number) => rowOf(id).querySelector('.mkl-state-note')?.textContent ?? ''
const stageCells = (box: HTMLElement) => [...box.querySelectorAll('td.mkl-stage-col')].map((one) =>
  `${one.querySelector('.mkl-stage-done')?.textContent} ${one.querySelector('.mkl-stage-pct')?.textContent}${one.classList.contains('mkl-stage-mine') ? ' — ваш ход' : ''}`)
const stagesOf = (id: number) => stageCells(rowOf(id))
// Страница накладной: другая сторона над заголовком, под ним — сколько строк и кодов (summary) и даты (dates); ход накладной —
// те же ячейки этапов, что в списке (strip); заголовки и ячейки таблицы, статус строки (по номеру) с подсказкой.
const details = () => screen.getByRole('region', { name: 'Передача' })
const kind = () => details().querySelector('.mk-head-kind')?.textContent
const subs = () => [...details().querySelectorAll('.mk-bill-sub')].map((one) => one.textContent)
const summary = () => subs()[0]
const dates = () => subs()[1]
const strip = () => stageCells(within(details()).getByRole('table', { name: 'Ход накладной' }))
const short = (iso: string) => createdText(iso, new Date())
const lines = () => within(details()).getByRole('table', { name: 'Строки накладной' })
const heads = () => within(lines()).getAllByRole('columnheader').map((one) => one.textContent)
const cells = () => within(lines()).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').map((one) => one.textContent))
const stage = (n: number) => {
  const cell = within(lines()).getAllByRole('row')[n].querySelector('td.mk-stage')
  const badge = cell?.querySelector('.badge')
  expect(cell?.getAttribute('aria-description')).toBe(badge?.getAttribute('data-tip'))
  return [badge?.textContent, badge?.className.replace('badge ', ''), badge?.getAttribute('data-tip')]
}
// Пояснение под статусом строки: текст и красное ли оно (что вернул клиент).
const rowNote = (n: number) => {
  const text = within(lines()).getAllByRole('row')[n].querySelector('.mk-stage-note')
  return [text?.textContent ?? '', text?.classList.contains('error') ?? false]
}
// Кнопки страницы накладной — ровно эти и в этом порядке; на кнопке шага — сколько кодов она затронет.
const expectButtons = (names: string[]) => expect(within(details()).queryAllByRole('button')).toEqual(names.map((name) => within(details()).getByRole('button', { name })))
// Кнопка страницы накладной по названию, число кодов на ней — любое: шаги делают только там.
const stepName = (name: string) => new RegExp(`^${name}( · |$)`)
const pageButton = (name: string) => within(details()).getByRole('button', { name: stepName(name) }) as HTMLButtonElement
const accepted = () => screen.findByText(/ · принята /)
// «Принять» на странице накладной и в окне подтверждения.
async function acceptOpen(actor: ReturnType<typeof userEvent.setup>) {
  await actor.click(pageButton('Принять'))
  await actor.click(within(screen.getByRole('dialog', { name: /^Принять накладную № \d+\?$/ })).getByRole('button', { name: 'Принять' }))
}
// Плашки клиента над таблицей: «Все», его шаг («Ваш ход») и итоги; число — только когда накладные есть.
const chipBar = () => screen.getByRole('group', { name: 'Накладные' })
const chipButtons = () => within(chipBar()).getAllByRole('button')
const chips = () => chipButtons().map((one) => one.textContent)
const pressed = () => chipButtons().filter((one) => one.getAttribute('aria-pressed') === 'true').map((one) => one.textContent)

// Список импортёра «Где товар»: полоса мест, группы (свёрнутая — с пометкой), номера строк по порядку.
const LIST = '/marking/importer-shipments'
const segments = () => within(screen.getByRole('group', { name: 'Где товар' })).getAllByRole('button')
const segment = (title: string) => segments().find((one) => one.querySelector('.mkl-place-title')?.textContent === title) as HTMLElement
const chosen = () => segments().filter((one) => one.getAttribute('aria-pressed') === 'true').map((one) => one.querySelector('.mkl-place-title')?.textContent)
const sub = (title: string) => segment(title).querySelector('.mkl-place-sub')?.textContent
const groupHeads = () => [...table().querySelectorAll('tr.mkl-group')]
const groups = () => groupHeads().map((one) => `${one.querySelector('button')?.textContent}: ${one.querySelector('.count')?.textContent}${one.querySelector('button')?.getAttribute('aria-expanded') === 'true' ? '' : ' (свёрнута)'}`)
const group = (title: string) => groupHeads().map((one) => one.querySelector('button') as HTMLButtonElement).find((one) => one.textContent === title) as HTMLButtonElement
// Заголовок группы, под которым стоит накладная.
const groupOf = (id: number) => {
  let head = rowOf(id).previousElementSibling
  while (head && !head.classList.contains('mkl-group')) head = head.previousElementSibling
  return head?.querySelector('button')?.textContent
}
const places = () => bodyRows().map((one) => one.querySelector('td.mkl-num-col')?.textContent)
const shown = () => screen.getByText(/^Показано/).textContent
const searchField = () => screen.getByRole('searchbox', { name: 'Поиск накладных' }) as HTMLInputElement
// «На этом шаге»: дни и пояснение — текст и класс; дней нет — null.
const step = (id: number) => ['b', 'span'].map((tag) => rowOf(id).querySelector(`td.mkl-step-col ${tag}`)).map((one) => one && [one.textContent, one.className])
// Раскрытая накладная: уголок, путь и строки (у «Где сейчас» — плашки и пояснения через « | »).
const opener = (id: number) => screen.getByRole('button', { name: `Строки накладной № ${id}` })
const path = (index = 0) => within(screen.getAllByRole('list', { name: 'Путь накладной' })[index]).getAllByRole('listitem').map((one) => {
  const chip = one.querySelector('.chip') as HTMLElement
  return [chip.firstChild?.textContent, chip.querySelector('time')?.textContent, chip.className]
})
const billLines = (id: number) => screen.getByRole('table', { name: `Строки накладной № ${id}` })
const lineCells = (id: number) => within(billLines(id)).getAllByRole('row').slice(1).map((row) =>
  [...row.querySelectorAll('td')].map((td) => td.className === 'mkl-line-where' ? [...td.querySelectorAll('span')].map((one) => one.textContent).join(' | ') : td.textContent))
// Со всеми группами: «У клиента» и «Отклонено» при открытии свёрнуты.
async function openAll() {
  const actor = await openAt(LIST)
  for (const title of ['У клиента', 'Отклонено']) await actor.click(group(title))
  return actor
}
// Накладная от дня декабря, решена в тот же день в 20:00; время — местное (без Z): дни считаются по местному календарю.
const local = (id: number, status: ImporterShipment['status'], day: number, extra: Partial<ImporterShipment> = {}) =>
  toImporter(id, status, `2026-12-${day}T08:05:00`, { decidedAt: status === 'sent' ? null : `2026-12-${day}T20:00:00`, ...extra })
// По накладной в каждом месте, новые сверху; у № 36 не введена одна строка из двух, а вторая — частью у клиента; № 33 вернул клиент.
const placed = (): ImporterShipment[] => [
  local(40, 'sent', 21),
  local(39, 'rejected', 20, { note: 'Брак' }),
  local(38, 'sent', 18, { cargoName: 'Хоргос Карго' }),
  local(37, 'accepted', 16, { progress: [part(1, { handed: 180, recipient: 'Ким', circulatedAt: '2026-12-17T10:00:00', handedAt: '2026-12-19T10:00:00' })] }),
  local(36, 'accepted', 15, { items: [item(5, 1, 100, { article: 'K23-08' }), item(5, 2, 80)], progress: [part(1, { accepted: 100 }),
    part(2, { circulated: 30, handed: 50, recipient: 'Ким', circulatedAt: '2026-12-16T10:00:00', circulatedSince: '2026-12-16T10:00:00', handedAt: '2026-12-18T10:00:00' })] }),
  local(35, 'accepted', 14, { progress: [part(1, { circulated: 180, circulatedAt: '2026-12-17T10:00:00', circulatedSince: '2026-12-17T10:00:00' })] }),
  local(34, 'accepted', 13, { progress: [part(1, { clientWaiting: 180, recipient: 'ТОО Алтын', circulatedAt: '2026-12-14T10:00:00', waitingSince: '2026-12-20T10:00:00' })] }),
  local(33, 'accepted', 12, { progress: [part(1, { circulated: 180, circulatedAt: '2026-12-13T10:00:00', circulatedSince: '2026-12-13T10:00:00', returned: { ...RETURNED, at: '2026-12-21T10:00:00' } })] }),
]

describe('Приёмка импортёра: полоса «Где товар»', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(placed()) })

  it('пять мест: коды — там, где лежат (и у накладной из другой группы), накладные — по группам; ход импортёра — у первых трёх', async () => {
    await openAt(LIST)
    expect(segments().map((one) => [...one.querySelectorAll('.mkl-place-title, .mkl-place-codes, .mkl-place-sub')].map((text) => text.textContent))).toEqual([
      ['Едет к вам', '360 кодов', '2 накладные ждут приёмки'], ['У вас, не в обороте', '100 кодов', '1 накладная · введите в оборот'], ['У вас, в обороте', '390 кодов', '2 накладные · передайте клиенту'],
      ['Ждёт клиента', '180 кодов', '1 накладная'], ['У клиента', '230 кодов', '1 накладная передана полностью'],
    ])
    expect(segments().map((one) => one.classList.contains('mine'))).toEqual([true, true, true, false, false])
    expect(document.querySelector('.mkl-place-sub.warn')).toBeNull()
    expect(chosen()).toEqual([])
    // Плашек «Ваш ход» у импортёра больше нет.
    expect(screen.queryByRole('group', { name: 'Накладные' })).toBeNull()
    expect(screen.queryByText('Ваш ход')).toBeNull()
  })

  it('клиент не принимает 3 дня — жёлтая строка; тысячи — с пробелом; коды места есть только у накладных других групп — «в N накладных»', async () => {
    importerShipments.mockResolvedValue([
      local(42, 'accepted', 12, { codeCount: 12480, progress: [part(1, { accepted: 12479, clientWaiting: 1 })] }),
      local(41, 'accepted', 12, { progress: [part(1, { circulated: 100, handed: 80 })] }),
      local(40, 'accepted', 12, { progress: [part(1, { circulated: 100, handed: 80 })] }),
    ])
    await openAt(LIST)
    expect(segments().map((one) => one.querySelector('.mkl-place-sub')?.textContent)).toEqual(['нет накладных', '1 накладная · введите в оборот', '2 накладные · передайте клиенту', 'в 1 накладной', 'в 2 накладных'])
    expect(segment('У вас, не в обороте').querySelector('.mkl-place-codes')?.textContent).toBe('12 479 кодов')
    cleanup()

    importerShipments.mockResolvedValue([local(40, 'accepted', 12, { progress: [part(1, { clientWaiting: 180, waitingSince: '2026-12-18T23:00:00' })] })])
    await openAt(LIST)
    expect([...document.querySelectorAll('.mkl-place-sub.warn')].map((one) => one.textContent)).toEqual(['1 накладная · не принята 3 дня'])
  })

  it('нажатие оставляет накладные с кодами в этом месте, каждую в своей группе (свёрнутую раскрывает), повторное — возвращает все; место — в адресе, без новой записи истории', async () => {
    const actor = await openAt(LIST)
    const length = window.history.length
    await actor.click(segment('У клиента'))
    // У № 36 часть кодов уже у клиента: накладная видна и здесь, в своей группе.
    expect([address(), chosen(), groups(), numbers()]).toEqual([`${LIST}?place=client`, ['У клиента'], ['Введите в оборот: 1', 'У клиента: 1'], ['36', '37']])
    expect(['Введите в оборот', 'У клиента'].map((title) => group(title).disabled)).toEqual([true, true])
    await actor.click(segment('У вас, в обороте'))
    expect([address(), chosen(), groups(), numbers()]).toEqual([`${LIST}?place=handover`, ['У вас, в обороте'], ['Введите в оборот: 1', 'Передайте клиенту: 2'], ['36', '35', '33']])
    // Числа полосы — по всем накладным, а не по выбранному месту.
    expect(sub('Едет к вам')).toBe('2 накладные ждут приёмки')
    await actor.click(segment('У вас, в обороте'))
    expect([address(), chosen(), numbers()]).toEqual([LIST, [], ['40', '38', '36', '35', '33', '34']])
    expect(groups().slice(-2)).toEqual(['У клиента: 1 (свёрнута)', 'Отклонено: 1 (свёрнута)'])
    expect(group('Примите коды').disabled).toBe(false)
    expect(window.history.length).toBe(length)
  })

  it.each([['take', 'Едет к вам', ['40', '38']], ['circulate', 'У вас, не в обороте', ['36']], ['waiting', 'Ждёт клиента', ['34']]])('?place=%s из адреса — выбрано «%s»', async (place, title, ids) => {
    await openAt(`${LIST}?place=${place}`)
    expect([chosen(), numbers()]).toEqual([[title], ids])
  })

  it.each(['?status=rejected', '?status=sent', '?place=rejected', '?place=foo'])('%s (старый или неверный) ничего не выбирает: видны все группы', async (query) => {
    await openAt(LIST + query)
    expect([chosen(), numbers(), groupHeads().length]).toEqual([[], ['40', '38', '36', '35', '33', '34'], 6])
    expect(group('Примите коды').disabled).toBe(false)
  })

  it('в выбранном месте кодов нет — выбор снят и из адреса убран (поиск остаётся), видны все; нажатие на пустое место ничего не меняет', async () => {
    importerShipments.mockResolvedValue(placed().filter((one) => one.status !== 'sent'))
    const actor = await openAt(`${LIST}?place=take&q=3`)
    await waitFor(() => expect(address()).toBe(`${LIST}?q=3`))
    expect([chosen(), sub('Едет к вам'), numbers()]).toEqual([[], 'нет накладных', ['36', '35', '33', '34', '37', '39']])
    expect(segment('Едет к вам').classList.contains('mine')).toBe(false)
    await actor.click(segment('Едет к вам'))
    await waitFor(() => expect(address()).toBe(`${LIST}?q=3`))
    expect([chosen(), numbers()]).toEqual([[], ['36', '35', '33', '34', '37', '39']])
  })

  it('выбрано место — нажатие на пустое его не снимает', async () => {
    importerShipments.mockResolvedValue(placed().filter((one) => one.status !== 'sent'))
    const actor = await openAt(`${LIST}?place=handover`)
    await actor.click(segment('Едет к вам'))
    expect([address(), chosen()]).toEqual([`${LIST}?place=handover`, ['У вас, в обороте']])
  })
})

describe('Приёмка импортёра: группы', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(placed()) })
  // 27 накладных, новые сверху (№ 127–101): done — уже у клиента, остальные ждут передачи клиенту.
  const many = (done: number[] = []) => Array.from({ length: 27 }, (_, index) => 127 - index).map((id) => local(id, 'accepted', 12, { progress: [part(1, done.includes(id) ? { handed: 180 } : { circulated: 180 })] }))
  const pager = () => within(screen.getByRole('navigation', { name: 'Страницы' }))

  it('по порядку цепочки, с числом накладных; «У клиента» и «Отклонено» свёрнуты; заметное число — где ход импортёра', async () => {
    await openAt(LIST)
    expect(groups()).toEqual(['Примите коды: 2', 'Введите в оборот: 1', 'Передайте клиенту: 2', 'Ждёт клиента: 1', 'У клиента: 1 (свёрнута)', 'Отклонено: 1 (свёрнута)'])
    expect(groupHeads().map((one) => one.querySelector('.count')?.className)).toEqual(['count warn', 'count warn', 'count warn', 'count', 'count', 'count'])
    expect([numbers(), places(), shown()]).toEqual([['40', '38', '36', '35', '33', '34'], ['1', '2', '3', '4', '5', '6'], 'Показано 6 из 8'])
  })

  it('нажатие на заголовок сворачивает и разворачивает; № — только по открытым строкам; адрес тот же', async () => {
    const actor = await openAt(LIST)
    await actor.click(group('Передайте клиенту'))
    expect([groups()[2], numbers(), places(), shown()]).toEqual(['Передайте клиенту: 2 (свёрнута)', ['40', '38', '36', '34'], ['1', '2', '3', '4'], 'Показано 4 из 8'])
    await actor.click(group('Отклонено'))
    await actor.click(group('Передайте клиенту'))
    expect([groups()[5], numbers(), shown()]).toEqual(['Отклонено: 1', ['40', '38', '36', '35', '33', '34', '39'], 'Показано 7 из 8'])
    expect(address()).toBe(LIST)
  })

  it('группа раскрылась на следующей странице — открывается она; из накладной «Приёмка» возвращает туда же, группа раскрыта; свернули — снова первая страница', async () => {
    importerShipments.mockResolvedValue(many([102, 101]))
    const actor = await openAt(LIST)
    expect([groups(), shown()]).toEqual([['Передайте клиенту: 25', 'У клиента: 2 (свёрнута)'], 'Показано 25 из 27'])
    await actor.click(group('У клиента'))
    const second = [`${LIST}?page=2`, ['У клиента: 2'], ['102', '101'], ['26', '27']]
    expect([address(), groups(), numbers(), places()]).toEqual(second)

    await actor.click(within(rowOf(101)).getByRole('link'))
    expect(address()).toBe(`${LIST}?id=101&page=2`)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([address(), groups(), numbers(), places()]).toEqual(second)

    await actor.click(group('У клиента'))
    expect([address(), groups()]).toEqual([LIST, ['Передайте клиенту: 25', 'У клиента: 2 (свёрнута)']])
  })

  it('больше 25 накладных — страницы: № сквозной, заголовок группы повторяется; выбрали место — снова первая', async () => {
    importerShipments.mockResolvedValue(many())
    const actor = await openAt(LIST)
    expect(numbers()).toHaveLength(25)
    await actor.click(pager().getByRole('button', { name: '2' }))
    expect([address(), groups(), numbers(), places()]).toEqual([`${LIST}?page=2`, ['Передайте клиенту: 27'], ['102', '101'], ['26', '27']])
    await actor.click(segment('У вас, в обороте'))
    expect([address(), numbers().length]).toEqual([`${LIST}?place=handover`, 25])
  })
})

// Уведомление о новой накладной ведёт на уже открытую «Приёмку» (navigate с refresh): в прежнем списке этой накладной нет.
describe('Приёмка импортёра: открыть заново', () => {
  it('переход с refresh на накладную, которой нет в прежнем списке, — накладные перечитываются, она открывается; без refresh — «не найдена»', async () => {
    importerShipments.mockResolvedValue([local(101, 'accepted', 12)])
    await openAt(LIST)
    importerShipments.mockResolvedValue([local(102, 'sent', 13), local(101, 'accepted', 12)])

    act(() => navigate(`${LIST}?id=102`, { search: true }))
    expect(screen.getByRole('heading', { name: 'Накладная не найдена' })).toBeTruthy()
    expect(importerShipments).toHaveBeenCalledTimes(1)

    act(() => navigate(`${LIST}?id=102`, { search: true, refresh: true }))
    expect(screen.queryByRole('heading', { name: 'Накладная не найдена' })).toBeNull()
    expect(await screen.findByRole('heading', { level: 1, name: 'Накладная № 102' })).toBeTruthy()
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(address()).toBe(`${LIST}?id=102`)
  })
})

describe('Приёмка импортёра: из списка в накладную и обратно', () => {
  it('«Приёмка» возвращает к тому же месту, поиску и странице; строка и ссылка с номером ведут на один адрес', async () => {
    importerShipments.mockResolvedValue(Array.from({ length: 27 }, (_, index) => local(127 - index, 'accepted', 12, { progress: [part(1, { circulated: 180 })] })))
    const query = String(new URLSearchParams({ place: 'handover', q: 'урумчи', page: '2' }))
    const actor = await openAt(`${LIST}?${query}`)
    expect(numbers()).toEqual(['102', '101'])
    expect(within(rowOf(101)).getByRole('link', { name: '№ 101' }).getAttribute('href')).toBe(`${LIST}?id=101&${query}`)
    await actor.click(within(rowOf(101)).getByText('Урумчи Логистик'))
    expect(address()).toBe(`${LIST}?id=101&${query}`)
    expect(within(details()).getByRole('heading', { level: 1, name: 'Накладная № 101' })).toBeTruthy()
    expect(kind()).toBe('Логистика · Урумчи Логистик')
    expect(screen.queryByRole('table', { name: 'Накладные' })).toBeNull()

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([address(), chosen(), searchField().value, numbers()]).toEqual([`${LIST}?${query}`, ['У вас, в обороте'], 'урумчи', ['102', '101']])
    await actor.click(within(rowOf(102)).getByRole('link', { name: '№ 102' }))
    expect(address()).toBe(`${LIST}?id=102&${query}`)
  })

  it('группы и раскрытые накладные — какими были до ухода; открыли страницу заново — как в начале', async () => {
    importerShipments.mockResolvedValue(placed())
    const actor = await openAt(LIST)
    await actor.click(group('У клиента'))
    await actor.click(group('Введите в оборот'))
    await actor.click(opener(40))
    await actor.click(within(rowOf(37)).getByRole('link'))
    expect(address()).toBe(`${LIST}?id=37`)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(groups()).toEqual(['Примите коды: 2', 'Введите в оборот: 1 (свёрнута)', 'Передайте клиенту: 2', 'Ждёт клиента: 1', 'У клиента: 1', 'Отклонено: 1 (свёрнута)'])
    expect([40, 38].map((id) => opener(id).getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    cleanup()

    await openAt(LIST)
    expect([groups()[1], groups()[4], opener(40).getAttribute('aria-expanded')]).toEqual(['Введите в оборот: 1', 'У клиента: 1 (свёрнута)', 'false'])
  })
})

describe('Приёмка импортёра: таблица', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(placed()) })

  it('столбцы и поиск в шапке страницы; кнопок действий в строках нет — только уголок раскрытия; имени файла нет ни в таблице, ни в подсказках, ни в раскрытых накладных', async () => {
    const actor = await openAll()
    expect(within(table()).getAllByRole('columnheader').map((one) => one.getAttribute('aria-label') ?? one.textContent))
      .toEqual(['Строки накладной', '№', 'Логистика', 'Клиент', 'Накладная', 'Кодов', 'Принято', 'Введено в оборот', 'У клиента', 'На этом шаге'])
    expect(numbers()).toEqual(['40', '38', '36', '35', '33', '34', '37', '39'])
    expect(bodyRows().map((one) => within(one).getAllByRole('button').map((button) => button.getAttribute('aria-label')))).toEqual(numbers().map((id) => [`Строки накладной № ${id}`]))
    expect(searchField().placeholder).toBe('Логистика, клиент или номер накладной')
    expect(searchField().closest('section[aria-label="Накладные"]')).toBeNull()

    for (const id of numbers()) await actor.click(opener(Number(id)))
    expect(document.querySelectorAll('tr.mkl-details')).toHaveLength(8)
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it('этапы — в кодах: принято, введено в оборот, у клиента; жёлтый — этап, где ход импортёра; ход не его — жёлтого нет', async () => {
    await openAll()
    const DONE = '180 100%', NONE = '0 0%', MINE = '0 0% — ваш ход'
    expect(numbers().map((id) => [id, ...stagesOf(Number(id))])).toEqual([
      ['40', MINE, NONE, NONE], ['38', MINE, NONE, NONE], ['36', DONE, '80 44% — ваш ход', '50 28%'], ['35', DONE, DONE, MINE], ['33', DONE, DONE, MINE],
      ['34', DONE, DONE, NONE], ['37', DONE, DONE, DONE], ['39', NONE, NONE, NONE],
    ])
    expect(rowOf(35).querySelector('td.mkl-stage-mine')?.getAttribute('data-tip')).toBe('У клиента: 0 из 180 кодов · ваш ход')
  })

  it('«На этом шаге» — сколько дней стоит (от 3 — заметно) и что с накладной; у клиента и у отклонённой дней нет', async () => {
    await openAll()
    expect(numbers().map((id) => [id, ...step(Number(id))])).toEqual([
      ['40', ['сегодня', 'mkl-days'], ['ждёт приёмки', 'mkl-step-note']],
      ['38', ['3 дня', 'mkl-days slow'], ['ждёт приёмки', 'mkl-step-note']],
      ['36', ['6 дней', 'mkl-days slow'], ['не в обороте 1 строка из 2', 'mkl-step-note']],
      ['35', ['4 дня', 'mkl-days slow'], ['ИП Сёмин', 'mkl-step-note']],
      ['33', ['сегодня', 'mkl-days'], ['вернул клиент: 1 строка', 'mkl-step-note error']],
      ['34', ['1 день', 'mkl-days'], ['ТОО Алтын', 'mkl-step-note']],
      ['37', null, ['Ким · передано 19.12', 'mkl-step-note']],
      ['39', null, ['Брак', 'mkl-step-note error']],
    ])
  })

  it('«Клиент» — клиенты заказов накладной, и до приёмки; не известен — прочерк; то же имя в «На этом шаге» не повторяется, другой получатель — остаётся; поиск находит по клиенту', async () => {
    const own = { clientName: 'ИП Сёмин' }
    importerShipments.mockResolvedValue([
      local(40, 'sent', 21, own),
      local(39, 'rejected', 20, { ...own, note: 'Брак' }),
      local(38, 'sent', 18),
      local(37, 'accepted', 16, { ...own, progress: [part(1, { handed: 180, handedAt: '2026-12-19T10:00:00' })] }),
      local(35, 'accepted', 14, { ...own, progress: [part(1, { circulated: 180, circulatedSince: '2026-12-17T10:00:00' })] }),
      local(34, 'accepted', 13, { ...own, progress: [part(1, { clientWaiting: 180, recipient: 'ТОО Алтын', waitingSince: '2026-12-20T10:00:00' })] }),
    ])
    const actor = await openAll()
    expect(numbers().map((id) => [id, rowOf(Number(id)).querySelectorAll('td.mkl-client-col')[1].textContent, step(Number(id))[1]?.[0]])).toEqual([
      ['40', 'ИП Сёмин', 'ждёт приёмки'], ['38', '—', 'ждёт приёмки'], ['35', 'ИП Сёмин', 'ждёт передачи'], ['34', 'ИП Сёмин', 'ТОО Алтын'], ['37', 'ИП Сёмин', 'передано 19.12'], ['39', 'ИП Сёмин', 'Брак'],
    ])
    await actor.type(searchField(), 'семин')
    expect(numbers()).toEqual(['40', '35', '34', '37', '39'])
  })

  it('приехало не всё — «На этом шаге» красным; отклонила система — её причина без кавычек', async () => {
    importerShipments.mockResolvedValue([
      local(41, 'accepted', 21, { codeCount: 230, items: [item(5, 1, 180, { status: 'accepted', missing: 5, missingBoxes: ['15271-004'] }), item(5, 2, 50, { status: 'rejected', note: 'Нет в машине' })], progress: [part(1, { accepted: 175 })] }),
      local(40, 'rejected', 20, { note: 'Импортёр удалён', rejectedBySystem: true }),
    ])
    const actor = await openAt(LIST)
    await actor.click(group('Отклонено'))
    expect([step(41), step(40)]).toEqual([[['сегодня', 'mkl-days'], ['не приехала 1 строка · не приехала 1 коробка', 'mkl-step-note error']], [null, ['Импортёр удалён', 'mkl-step-note error']]])
  })
})

describe('Приёмка импортёра: раскрытая накладная', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(placed()) })

  it('уголок раскрывает путь и строки, а накладную не открывает; повторно — сворачивает; столбца «Коробка» нет', async () => {
    const actor = await openAt(LIST)
    const state = () => [address(), opener(36).getAttribute('aria-expanded'), opener(36).getAttribute('data-tip'), document.querySelectorAll('tr.mkl-details').length]
    expect(state()).toEqual([LIST, 'false', 'Раскрыть', 0])
    await actor.click(opener(36))
    expect(state()).toEqual([LIST, 'true', 'Свернуть', 1])
    expect(path()).toEqual([['Принято вами', '15.12, 20:00', 'chip'], ['Введено в оборот: 1', '16.12, 10:00', 'chip'], ['У клиента: 1', '18.12, 10:00', 'chip']])
    expect(within(billLines(36)).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['№', 'Артикул', 'Товар', 'Кодов', 'Где сейчас', 'С какого числа'])
    expect(lineCells(36)).toEqual([
      ['1', 'K23-08', 'Товар 1', '100', 'У вас, не в обороте', '15.12, 20:00'],
      ['2', '—', 'Товар 2', '80', 'У вас, в обороте: 30 | ИП Сёмин | У клиента: 50 | Ким', '16.12, 10:00'],
    ])
    await actor.click(opener(36))
    expect(state()).toEqual([LIST, 'false', 'Раскрыть', 0])
  })

  it('раскрыть можно несколько; щелчок рядом с уголком и внутри раскрытой накладную не открывает', async () => {
    const actor = await openAll()
    for (const id of [40, 33, 39]) await actor.click(opener(id))
    expect([0, 1, 2].map(path)).toEqual([
      [['Ждёт приёмки: 1', '21.12, 08:05', 'chip warn']],
      [['Принято вами', '12.12, 20:00', 'chip'], ['Введено в оборот: 1', '13.12, 10:00', 'chip'], ['Клиент вернул: 1', '21.12, 10:00', 'chip error']],
      [['Отклонено вами: 1', '20.12, 20:00', 'chip error']],
    ])
    expect([40, 33, 39].map((id) => lineCells(id)[0].slice(-3))).toEqual([
      ['180', 'Ждёт приёмки', '21.12, 08:05'], ['180', 'Вернул клиент | у вас, в обороте · Брак', '21.12, 10:00'], ['180', 'Отклонено | Брак', '20.12, 20:00'],
    ])
    expect([40, 33, 39].map((id) => billLines(id).querySelector('.badge')?.className)).toEqual(['badge warn', 'badge error', 'badge error'])
    await actor.click(opener(40).closest('td') as HTMLElement)
    await actor.click(screen.getAllByText('Где сейчас')[0])
    expect([address(), document.querySelectorAll('tr.mkl-details').length]).toEqual([LIST, 3])
  })

  it('«Открыть накладную» — её страница, место в адресе сохраняется', async () => {
    const actor = await openAt(`${LIST}?place=circulate`)
    await actor.click(opener(36))
    await actor.click(screen.getByRole('link', { name: 'Открыть накладную' }))
    expect(address()).toBe(`${LIST}?id=36&place=circulate`)
    expect(within(details()).getByRole('heading', { level: 1, name: 'Накладная № 36' })).toBeTruthy()
  })
})

describe('Приёмка импортёра: поиск', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(placed()) })

  it('раскрывает свёрнутую группу с найденной накладной, заголовок неактивен; поиск стёрли — она снова свёрнута', async () => {
    const actor = await openAt(LIST)
    await actor.type(searchField(), '№ 37')
    expect([address(), groups(), numbers(), places(), shown()]).toEqual([`${LIST}?${new URLSearchParams({ q: '№ 37' })}`, ['У клиента: 1'], ['37'], ['1'], 'Показано 1 из 1'])
    expect(group('У клиента').disabled).toBe(true)
    await actor.clear(searchField())
    expect([address(), groups()[4], numbers()]).toEqual([LIST, 'У клиента: 1 (свёрнута)', ['40', '38', '36', '35', '33', '34']])
  })

  it.each([['отправитель', 'хоргос', ['38']], ['артикул', 'k23-08', ['36']]])('%s — «%s»', async (_, query, ids) => {
    const actor = await openAt(LIST)
    await actor.type(searchField(), query)
    expect(numbers()).toEqual(ids)
  })

  it('действует внутри выбранного места, оба — в адресе; ничего не нашлось — «Ничего не найдено…» на всю ширину', async () => {
    const actor = await openAt(LIST)
    await actor.click(segment('Едет к вам'))
    await actor.type(searchField(), '36')
    expect(address()).toBe(`${LIST}?place=take&q=36`)
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.').closest('td')?.colSpan).toBe(10)
    await actor.click(segment('Едет к вам'))
    expect([address(), numbers()]).toEqual([`${LIST}?q=36`, ['36']])
  })
})

describe('Приёмка импортёра: подробности', () => {
  it('?id= — эта накладная: под номером — сколько строк и кодов и даты, ход — этапами; строки двух заказов, одинаковые товары — двумя строками; имён файлов нет', async () => {
    await openAt('/marking/importer-shipments?id=4')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 4')
    expect(kind()).toBe('Логистика · Урумчи Логистик')
    expect([summary(), dates()]).toEqual(['3 строки · 161 код', `отправлена ${short('2026-12-05T08:00:00Z')} · принята ${short('2026-12-05T20:00:00Z')}`])
    expect(within(within(details()).getByRole('table', { name: 'Ход накладной' })).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['Принято', 'Введено в оборот', 'У клиента'])
    expect(strip()).toEqual(['161 100%', '0 0%', '0 0%'])
    // Пути остановками и нижней строки больше нет.
    expect(within(details()).queryByRole('navigation')).toBeNull()
    expect(details().querySelector('.mk-bottombar')).toBeNull()
    // Принята целиком, шага нет — бейдж вместо кнопок, пояснений нет.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
    expect(within(details()).queryByText(/Причина|вернулись/)).toBeNull()

    // Строки — в порядке позиций накладной.
    expect(heads()).toEqual(['№', 'Артикул', 'Наименование', 'Размерный ряд', 'Коды', 'Статус'])
    expect(cells()).toEqual([
      ['1', 'H-2206-1', 'Ботинки', '36-1, 37-2', '60 кодов', 'Принято'],
      ['2', 'H-2206-1', 'Ботинки', '36-1, 37-2', '5 кодов', 'Принято'],
      ['3', '—', 'Товар 1', '—', '96 кодов', 'Принято'],
    ])
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it('ждущая: шаг получателя — жёлтый этап «Принято» и «Примите коды» у строк, «Принять» с числом кодов — последней; пустые столбцы не показаны', async () => {
    await openAt('/marking/importer-shipments?id=7')

    expect([summary(), dates()]).toEqual(['1 строка · 180 кодов', `отправлена ${short('2026-12-13T08:00:00Z')}`])
    expect(strip()).toEqual(['0 0% — ваш ход', '0 0%', '0 0%'])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'])
    expect(details().querySelector('.mk-head .badge')).toBeNull()
    expect(heads()).toEqual(['№', 'Наименование', 'Коды', 'Статус'])
    expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
    expect(stage(1)).toEqual(['Примите коды', 'warn', null])
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
  })

  it('отклонённая — причина сверху и у строк, коды вернулись логистике; отклонила система — её причина без кавычек', async () => {
    await openAt('/marking/importer-shipments?id=5')
    expect(dates()).toBe(`отправлена ${short('2026-12-11T08:00:00Z')} · отклонена ${short('2026-12-11T20:00:00Z')}`)
    expect(strip()).toEqual(['0 0%', '0 0%', '0 0%'])
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Отклонено')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись логистике.`)).toBeTruthy()
    expect(stage(1)).toEqual(['Отклонено', 'error', `Причина: «${REASON}»`])

    cleanup()
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Импортёр удалён' } : one))
    await openAt('/marking/importer-shipments?id=2')
    expect(within(details()).getByText('Отклонила система: Импортёр удалён. Коды вернулись логистике.')).toBeTruthy()
    expect(stage(1)[2]).toBe('Отклонила система: Импортёр удалён')
  })

  describe('строки заказа (rows)', () => {
    const FIELDS = [{ key: 'name', title: 'Наименование' }, { key: 'article', title: 'Артикул' }, { key: 'brand', title: 'Торговая марка' }, { key: 'child', title: 'Детская обувь' }, { key: 'color', title: 'Цвет' }]
    // Накладная 4: строка 2 — без фото и кода коробки; третьей (другой заказ) в ответе нет; «Цвет» пуст у всех.
    const rows = (): BillRows => ({ fields: FIELDS, rows: [
      { fileId: 3, sourceRow: 1, cells: { name: 'Ботинки зимние', article: 'H-2206-1', brand: 'BONAVI', child: 'Да' }, boxCode: '15274-001', photo: 'data:image/png;base64,AAAA' },
      { fileId: 3, sourceRow: 2, cells: { brand: 'BONAVI' }, boxCode: '', photo: '' },
    ] })

    it('поля, фото и код коробки; пустой столбец скрыт; строки нет в ответе — из накладной; фото открывается крупно', async () => {
      billRows.mockResolvedValue(rows())
      vi.mocked(importerShipmentsApi.photoUrl).mockImplementation((id, fileId, row) => `/photo/${id}/${fileId}/${row}`)
      const actor = await openAt('/marking/importer-shipments?id=4')
      await screen.findByText('15274-001')

      expect(billRows.mock.calls).toEqual([[4]])
      expect(heads()).toEqual(['№', 'Фото', 'Наименование', 'Артикул', 'Торговая марка', 'Детская', 'Код коробки', 'Коды', 'Статус'])
      expect(cells()).toEqual([
        ['1', '', 'Ботинки', 'H-2206-1', 'BONAVI', 'Да', '15274-001', '60 кодов', 'Принято'],
        ['2', '', 'Ботинки', 'H-2206-1', 'BONAVI', '—', '—', '5 кодов', 'Принято'],
        ['3', '', 'Товар 1', '—', '—', '—', '—', '96 кодов', 'Принято'],
      ])
      expect(lines().className).toBe('sheet mk-table mk-has-marks mk-pin-article mk-has-photo')

      expect(within(lines()).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Фото строки 1'])
      await actor.click(within(lines()).getByRole('button', { name: 'Фото строки 1' }))
      expect(within(screen.getByRole('dialog', { name: 'Фотографии товара' })).getByRole('img').getAttribute('src')).toBe('/photo/4/3/1')
    })

    it('запрос упал — таблица из накладной, «Принять» работает, строки заказа после решения не перезапрашиваются', async () => {
      billRows.mockRejectedValue(new Error('Сеть недоступна'))
      accept.mockResolvedValue({} as ImporterShipment)
      const actor = await openAt('/marking/importer-shipments?id=7')
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
      expect(screen.queryByText('Сеть недоступна')).toBeNull()

      shipments.mockResolvedValue(list().map((one) => one.id === 7 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))
      await acceptOpen(actor)
      expect(accept.mock.calls).toEqual([[7, 180]])
      expect(await accepted()).toBeTruthy()
      expect(stage(1)).toEqual(['Принято', 'ok', null])
      expect(billRows).toHaveBeenCalledTimes(1)
    })

    it('открыли другую накладную — её строки, опоздавший ответ прошлой не применяется', async () => {
      let answer = (_: BillRows) => {}
      billRows.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      await openAt('/marking/importer-shipments?id=4')
      act(() => navigate('/marking/importer-shipments?id=7', { search: true }))
      expect(billRows.mock.calls).toEqual([[4], [7]])
      await act(async () => answer({ fields: FIELDS, rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15274-001', photo: '' }] }))
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
    })
  })

  it.each([
    ['/marking/importer-shipments?id=999', '/marking/importer-shipments', list],
    ['/marking/importer-shipments?id=999&place=client&q=9&page=2', '/marking/importer-shipments?place=client&q=9&page=2', list],
    ['/marking/importer-shipments?id=5', '/marking/importer-shipments', () => []],
  ])('чужая или несуществующая накладная (%s) — «Накладная не найдена», без её данных, со ссылкой назад', async (path, back, all) => {
    // Накладной нет в списке импортёра: другого импортёра или её нет вовсе — запроса по номеру нет.
    shipments.mockResolvedValue(all())
    await openAt(path)

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
    expect(screen.getByText('Её нет среди ваших накладных')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe(back)
  })
})

describe('Приёмка импортёра: состояния', () => {
  it('загрузка — «Загружаем…»', () => {
    shipments.mockReturnValue(new Promise(() => {}))
    window.history.replaceState(null, '', '/marking/importer-shipments')
    render(<AcceptancePage user={importer} onLogout={() => {}} />)
    expect(screen.getByText('Загружаем…')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Приёмка')
  })

  it('ошибка — её текст, «Повторить» загружает снова', async () => {
    shipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await openAt('/marking/importer-shipments')

    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect(screen.queryByRole('table')).toBeNull()
    await actor.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('table', { name: 'Накладные' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(shipments).toHaveBeenCalledTimes(2)
  })

  it('накладных нет — «Передач от логистики пока нет»', async () => {
    shipments.mockResolvedValue([])
    await openAt('/marking/importer-shipments')
    expect(screen.getByText('Передач от логистики пока нет').closest('td')?.colSpan).toBe(10)
    expect(segments().map((one) => one.querySelector('.mkl-place-sub')?.textContent)).toEqual(Array(5).fill('нет накладных'))
    expect(document.querySelector('.mkl-place.mine')).toBeNull()
  })
})

// Передачи логистики импортёру: №12 ждёт, №11 отклонена, №10 принята, №9 отклонила система — логистика удалена.
const toImporter = (id: number, status: ImporterShipment['status'], createdAt: string, extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
  id, status, note: '', rejectedBySystem: false, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 9, importerName: 'ТОО Импорт', importerBin: '123456789012',
  importerDeleted: false, codeCount: 180, createdAt, decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items: [item(5, 1, 180)], ...extra,
})
const importerList = (): ImporterShipment[] => [
  toImporter(12, 'sent', '2026-12-14T08:00:00Z'),
  toImporter(11, 'rejected', '2026-12-13T08:00:00Z', { note: 'Не тот товар' }),
  toImporter(10, 'accepted', '2026-12-12T08:00:00Z'),
  toImporter(9, 'rejected', '2026-12-11T08:00:00Z', { note: 'Импортёр удалён', rejectedBySystem: true, importerDeleted: true, importerName: 'ТОО Старый', cargoDeleted: true,
    codeCount: 64, items: [item(4, 1, 64)] }),
]

describe('Приёмка импортёра: решение', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(importerList()) })

  it('столбец «Логистика»; удалённая логистика — «(удалён)»; у решённой накладной кнопок нет и на её странице', async () => {
    const actor = await openAll()

    expect(within(table()).getByRole('columnheader', { name: 'Логистика' })).toBeTruthy()
    expect(within(rowOf(9)).getByText('Урумчи Логистик (удалён)')).toBeTruthy()

    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByText(/ · принята /)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('«Принять» — accept, накладные перечитаны, открытая остаётся и уже «Принято»', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openAt('/marking/importer-shipments?id=12&place=take')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await acceptOpen(actor)

    expect(accept).toHaveBeenCalledWith(12, 180)
    expect(await accepted()).toBeTruthy()
    expect(address()).toBe('/marking/importer-shipments?id=12&place=take')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 12' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: stepName('Принять') })).toBeNull()
    // Кнопки исчезли — фокус на странице накладной, а не на body; итог — диктору.
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).getByRole('status').textContent).toBe('Передача принята')
  })

  it('принята последняя ждущая накладная — «Приёмка» из неё ведёт ко всем накладным: место опустело, выбор снят и из адреса убран', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openAt('/marking/importer-shipments?id=12&place=take')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z', progress: [part(1, { accepted: 180 })] } : one))
    await acceptOpen(actor)
    expect(await accepted()).toBeTruthy()

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    await waitFor(() => expect(address()).toBe('/marking/importer-shipments'))
    expect([chosen(), sub('Едет к вам')]).toEqual([[], 'нет накладных'])
    expect([groups(), numbers()]).toEqual([['Введите в оборот: 1', 'У клиента: 1 (свёрнута)', 'Отклонено: 2 (свёрнута)'], ['12']])
  })

  it('«Принять» спрашивает, сколько строк и кодов; «Отмена» — запроса нет', async () => {
    const actor = await openAt('/marking/importer-shipments?id=12')
    await actor.click(pageButton('Принять'))
    const box = within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' }))
    expect(box.getByText('1 строка, 180 кодов. Если приехало не всё — выберите в накладной «Приехало не всё».')).toBeTruthy()
    await actor.click(box.getByRole('button', { name: 'Отмена' }))
    expect(accept).not.toHaveBeenCalled()
  })

  it('накладная без логистики: «Вернуть в заказ» — после подтверждения undo и список без неё', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, undoable: true, direct: true, cargoName: 'Без логистики' } : one))
    undo.mockResolvedValue(null)
    const actor = await openAt('/marking/importer-shipments?id=10')
    expect(within(details()).getByText('Без логистики')).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull()
    importerShipments.mockResolvedValue(importerList().filter((one) => one.id !== 10))
    await actor.click(within(details()).getByRole('button', { name: 'Вернуть в заказ' }))
    await actor.click(within(screen.getByRole('dialog', { name: 'Вернуть накладную № 10 в заказ?' })).getByRole('button', { name: 'Вернуть в заказ' }))
    expect(undo.mock.calls).toEqual([[10]])
    expect(await screen.findByText('Коды вернулись в заказ')).toBeTruthy()
    expect(window.location.search).toBe('')
    // Принятых больше нет — нет и группы «У клиента», где стояла № 10.
    expect(groups()).toEqual(['Примите коды: 1', 'Отклонено: 2 (свёрнута)'])
  })

  it('«Отменить приёмку» — у принятой с undoable: после подтверждения undo, накладная снова ждёт решения, фокус на странице', async () => {
    const withUndo = importerList().map((one) => one.id === 10 ? { ...one, undoable: true } : one)
    importerShipments.mockResolvedValue(withUndo)
    undo.mockResolvedValue({} as ImporterShipment)
    const actor = await openAt('/marking/importer-shipments?id=10')
    const button = () => within(details()).queryByRole('button', { name: 'Отменить приёмку' })

    await actor.click(button() as HTMLElement)
    const box = () => within(screen.getByRole('dialog', { name: 'Отменить приёмку накладной № 10?' }))
    await actor.click(box().getByRole('button', { name: 'Не отменять' }))
    expect(undo).not.toHaveBeenCalled()

    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, status: 'sent', decidedAt: null } : one))
    await actor.click(button() as HTMLElement)
    await actor.click(box().getByRole('button', { name: 'Отменить приёмку' }))
    expect(undo.mock.calls).toEqual([[10]])
    expect(await within(details()).findByRole('button', { name: 'Принять · 180 кодов' })).toBeTruthy()
    expect(button()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(details()))
  })

  it.each<[string, Partial<ImporterShipment>]>([
    ['принята, undoable нет (старый сервер)', { status: 'accepted' }],
    ['принята, undoable: false', { status: 'accepted', undoable: false }],
    ['ждёт решения', { status: 'sent', decidedAt: null, undoable: true }],
    ['отклонена', { status: 'rejected', note: 'Брак', undoable: true }],
  ])('«Отменить приёмку» нет: %s', async (_, extra) => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, ...extra } : one))
    await openAt('/marking/importer-shipments?id=10')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 10' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull()
  })

  it('отменить приёмку нельзя (409) — сообщение сервера, накладные перечитаны', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, undoable: true } : one))
    undo.mockRejectedValue(Object.assign(new Error('Коды уже введены в оборот'), { status: 409 }))
    const actor = await openAt('/marking/importer-shipments?id=10')
    importerShipments.mockResolvedValue(importerList())
    await actor.click(within(details()).getByRole('button', { name: 'Отменить приёмку' }))
    await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отменить приёмку' }))
    expect(await screen.findByText('Коды уже введены в оборот')).toBeTruthy()
    await waitFor(() => expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull())
  })

  it('пока идёт «Принять»: индикатор только на ней, «Отклонить» недоступна', async () => {
    accept.mockReturnValue(new Promise(() => {}))
    const actor = await openAt('/marking/importer-shipments?id=12')

    await acceptOpen(actor)

    const [acceptButton, rejectButton] = ['Принять', 'Отклонить'].map(pageButton)
    expect(acceptButton.getAttribute('aria-busy')).toBe('true')
    expect(rejectButton.getAttribute('aria-busy')).toBeNull()
    expect([acceptButton.disabled, rejectButton.disabled]).toEqual([true, true])
  })

  it('ответ пришёл после ухода со страницы — адрес не меняется, список не перечитывается', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openAt('/marking/importer-shipments?id=12&place=take')
    await acceptOpen(actor)
    cleanup()

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(address()).toBe('/marking/importer-shipments?id=12&place=take')
    expect(importerShipments).toHaveBeenCalledTimes(1)
  })

  it('импортёр открыл другую накладную, пока шёл ответ, — она и остаётся, список тихо перечитан', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    await actor.click(group('У клиента'))
    await actor.click(within(rowOf(10)).getByRole('link'))
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z', progress: [part(1, { accepted: 180 })] } : one))

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))

    await waitFor(() => expect(importerShipments).toHaveBeenCalledTimes(2))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 10' })).toBeTruthy()
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([groupOf(12), step(12)[1]?.[0], sub('Едет к вам')]).toEqual(['Введите в оборот', 'принято полностью', 'нет накладных'])
  })

  it('ушёл в список, а приёмка не прошла — ошибка видна в списке', async () => {
    let fail = (_: Error) => {}
    accept.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))

    fail(new Error('Сеть недоступна'))

    expect((await screen.findByRole('alert')).textContent).toContain('Сеть недоступна')
    expect(importerShipments).toHaveBeenCalledTimes(2)
    // Итога диктору нет — только ошибка.
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('ошибка отклонения — окно открыто, причина в нём, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    reject.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=12')

    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот рейс')
    await actor.click(dialog.getByRole('button', { name: 'Отклонить' }))
    // Пока идёт запрос: индикатор на «Отклонить» в окне, «Отмена» и Esc окно не закрывают.
    expect(dialog.getByRole('button', { name: 'Отклонить' }).getAttribute('aria-busy')).toBe('true')
    expect((dialog.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement).disabled).toBe(true)
    await actor.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Отклонить передачу' })).toBeTruthy()

    fail(new Error('Сеть недоступна'))

    expect(await screen.findByText('Сеть недоступна')).toBeTruthy()
    await waitFor(() => expect(importerShipments).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Отклонить' }).getAttribute('aria-busy')).toBeNull())
    expect((dialog.getByRole('textbox', { name: 'Причина' }) as HTMLTextAreaElement).value).toBe('Не тот рейс')
    expect((dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('«Отклонить» — без причины нельзя; с причиной — reject и список перечитан', async () => {
    reject.mockResolvedValue(toImporter(12, 'rejected', '2026-12-14T08:00:00Z', { note: 'Не тот рейс' }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    const submit = dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот рейс ')
    await actor.click(submit)

    expect(reject).toHaveBeenCalledWith(12, 'Не тот рейс', 180)
    expect(await within(details()).findByText('Причина: «Не тот рейс». Коды вернулись логистике.')).toBeTruthy()
    expect(within(details()).getByRole('status').textContent).toBe('Передача отклонена')
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  it('уже решена (409) — сообщение сервера и список перечитан', async () => {
    accept.mockRejectedValue(Object.assign(new Error('Передача уже решена'), { status: 409 }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', rejectedBySystem: true, note: 'Импортёр отключён' } : one))

    await acceptOpen(actor)

    expect(await screen.findByText('Передача уже решена')).toBeTruthy()
    await waitFor(() => expect(within(details()).getByText('Отклонила система: Импортёр отключён. Коды вернулись логистике.')).toBeTruthy())
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  describe('«Приехало не всё»', () => {
    // Передача 12: строка 1 — две коробки по 60 кодов, строка 2 — 60 кодов, коды коробок не известны.
    const two = (extra: Partial<ImporterShipment> = {}, first: Partial<ShipmentItem> = {}, second: Partial<ShipmentItem> = {}) =>
      toImporter(12, 'sent', '2026-12-14T08:00:00Z', { items: [item(5, 1, 120, first), item(5, 2, 60, second)], ...extra })
    const withTwo = (one: ImporterShipment) => importerList().map((other) => other.id === 12 ? one : other)
    const box = () => screen.getByRole('dialog', { name: 'Приехало не всё' })
    const check = (name: string) => within(box()).getByRole('checkbox', { name }) as HTMLInputElement
    const submit = () => within(box()).getByRole('button', { name: /^Принять/ }) as HTMLButtonElement

    async function openMissing() {
      importerShipments.mockResolvedValue(withTwo(two()))
      boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }, { fileId: 5, sourceRow: 2, boxes: [] }])
      const actor = await openAt('/marking/importer-shipments?id=12')
      await actor.click(within(details()).getByRole('button', { name: 'Приехало не всё' }))
      // Отметка в шапке таблицы и три коробки.
      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(4))
      return actor
    }

    it('строки и их коробки отмечены, строка без кодов коробок — одной отметкой; снята часть — accept с count, коробками и причиной; итог — «Принято частично»', async () => {
      const actor = await openMissing()
      expect(boxes).toHaveBeenCalledWith(12)
      // Строка таблицы — коробка: код, артикул, товар, размеры, кодов.
      expect(within(within(box()).getByRole('table', { name: 'Коробки' })).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(1).map((cell) => cell.textContent)))
        .toEqual([['15271-001', '', 'Товар 1', '', '60'], ['15271-002', '', 'Товар 1', '', '60'], ['Вся строка', '', 'Товар 2', '', '60']])
      expect((within(box()).getAllByRole('checkbox') as HTMLInputElement[]).every((one) => one.checked)).toBe(true)
      expect(submit().disabled).toBe(true)

      await actor.click(check('15271-002'))
      await actor.click(check('Вся строка: Товар 2'))
      accept.mockResolvedValue({} as ImporterShipment)
      importerShipments.mockResolvedValue(withTwo(two({ status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' },
        { status: 'accepted', missing: 60, missingBoxes: ['15271-002'], note: 'Не приехала' }, { status: 'rejected', note: 'Не приехала' })))
      await actor.click(submit())

      expect(accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }, { fileId: 5, sourceRow: 2, boxes: [] }], 'Не приехала']])
      expect(await within(details()).findByText('Принятые коды у вас, остальные вернулись логистике.')).toBeTruthy()
      // Что не приехало — видимым текстом, а не только подсказкой на статусе.
      expect(within(details()).getByText('Не приехало: 15271-002; строка 2 целиком. Причина: «Не приехала».')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(details()).getByText('Принято частично')).toBeTruthy()
      expect(cells()).toEqual([['1', 'Товар 1', '60 из 120', 'Принято 60 из 120'], ['2', 'Товар 2', '60 кодов', 'Не приехало']])
      expect([stage(1), stage(2)]).toEqual([
        ['Принято 60 из 120', 'warn', 'Приехало не всё: нет 15271-002. Причина: «Не приехала»'], ['Не приехало', 'error', 'Причина: «Не приехала»'],
      ])
    })

    it('сняты все коробки строки — вся строка (boxes: []); снято всё — принять нельзя', async () => {
      const actor = await openMissing()
      for (const name of ['15271-001', '15271-002', 'Вся строка: Товар 2']) await actor.click(check(name))
      expect(submit().disabled).toBe(true)

      await actor.click(check('Вся строка: Товар 2'))
      await actor.click(submit())
      expect(accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: [] }], 'Не приехала']])
    })

    it('ошибка — в окне, отметки на месте; передачу тем временем решили — окна нет, ошибка на странице', async () => {
      accept.mockRejectedValue(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      await actor.click(submit())
      expect((await within(box()).findByRole('alert')).textContent).toBe('Логист изменил передачу')
      await waitFor(() => expect(submit().disabled).toBe(false))
      expect([check('15271-001').checked, check('15271-002').checked]).toEqual([true, false])

      importerShipments.mockResolvedValue(withTwo(two({ status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' })))
      await actor.click(submit())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(screen.getByText('Логист изменил передачу')).toBeTruthy()
    })

    it('409: логист изменил передачу — в окне новые коробки, отметка и причина целы, повтор уходит с новым codeCount', async () => {
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      const reason = () => within(box()).getByRole('textbox', { name: 'Причина' }) as HTMLInputElement
      await actor.clear(reason())
      await actor.type(reason(), 'Потеряли')
      accept.mockRejectedValueOnce(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      // Строку 2 логист забрал: осталось 120 кодов.
      importerShipments.mockResolvedValue(withTwo(two({ items: [item(5, 1, 120)], codeCount: 120 })))
      boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }])
      await actor.click(submit())

      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(3))
      expect(within(box()).getByRole('alert').textContent).toBe('Логист изменил передачу')
      expect([check('15271-001').checked, check('15271-002').checked, reason().value]).toEqual([true, false, 'Потеряли'])
      await waitFor(() => expect(submit().disabled).toBe(false))
      await actor.click(submit())
      expect(accept.mock.calls.map(([, count]) => count)).toEqual([180, 120])
      expect(accept).toHaveBeenLastCalledWith(12, 120, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }], 'Потеряли')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it.each([['в списке есть другие', () => importerList().slice(1)], ['передач не осталось', () => []]])('409: логист забрал передачу целиком (%s) — окна нет, ошибка видна', async (_, rest) => {
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      accept.mockRejectedValue(Object.assign(new Error('Логист забрал передачу'), { status: 409 }))
      importerShipments.mockResolvedValue(rest())
      await actor.click(submit())

      expect(await screen.findByText('Накладная не найдена')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByText('Логист забрал передачу')).toBeTruthy()
    })
  })

  it('«изменена» — у передачи, которую логист менял; не менял — нет', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, changedAt: '2026-12-14T09:30:00Z' } : one))
    const actor = await openAt('/marking/importer-shipments?id=12')
    expect(dates()).toBe(`отправлена ${short('2026-12-14T08:00:00Z')} · изменена ${short('2026-12-14T09:30:00Z')}`)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(within(rowOf(12)).getByText(/ · изменена 14\.12, /)).toBeTruthy()
    await actor.click(group('У клиента'))
    expect(within(rowOf(10)).queryByText(/изменена/)).toBeNull()
    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(within(details()).queryByText(/изменена/)).toBeNull()
  })
})

// Где коды строки накладной; строка — как у item (файл 5).
const part = (sourceRow: number, extra: Partial<BillProgress>): BillProgress =>
  ({ fileId: 5, sourceRow, accepted: 0, circulated: 0, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, clientId: 5, clientBin: '', ...extra })
const inWork = (id: number, progress: BillProgress[] | null, extra: Partial<ImporterShipment> = {}) => toImporter(id, 'accepted', `2026-12-${String(id - 20).padStart(2, '0')}T08:00:00Z`, { progress, ...extra })
const RETURNED = { boxes: null, count: 180, note: 'Брак', bySystem: false, at: '' }
// Новые сверху: у каждого шага — накладная; 24 вернул клиент, 21 — старый сервер (progress нет).
const steps = (): ImporterShipment[] => [
  toImporter(29, 'rejected', '2026-12-09T08:00:00Z', { note: 'Брак' }),
  inWork(28, [part(1, { handed: 180 })]),
  inWork(27, [part(1, { circulated: 180 })]),
  toImporter(26, 'sent', '2026-12-06T08:00:00Z'),
  inWork(25, [part(1, { accepted: 180 })]),
  inWork(24, [part(1, { circulated: 180, returned: RETURNED })]),
  inWork(23, [part(1, { clientWaiting: 180 })]),
  toImporter(21, 'accepted', '2026-12-01T08:00:00Z'),
]
const confirm = (title: string) => within(screen.getByRole('dialog', { name: title }))

// Ответ сервера о строках 1–3 файла 5 с правилом: один код ТН ВЭД на строку, сертификат на всех один.
const CERTIFICATE = { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345' }
const RULED: BillRows = { fields: [], rows: [1, 2, 3].map((sourceRow) => ({ fileId: 5, sourceRow, cells: {}, boxCode: '', photo: '',
  rule: { tnved: '36–41: 6403911100', document: 'Сертификат ЕАЭС KG 417/043.CN.02.12345', parts: { ...CERTIFICATE, from: '2025-07-10', to: '2027-07-09' } } })) }
// Окно «Ввести в оборот»: заполнить всё, чего нет в правиле (№ товаров в ДТ — 1, 2, …), и нажать кнопку с числом кодов. circulated —
// details, которые при этом уходят на сервер про строки sourceRows.
const circulation = () => confirm('Ввести в оборот')
async function circulateOpen(actor: ReturnType<typeof userEvent.setup>, codes: string) {
  const set = (field: HTMLElement, value: string) => { fireEvent.change(field, { target: { value } }) }
  // ТН ВЭД приходит со строками заказа — позже самой накладной.
  await waitFor(() => expect(circulation().getAllByLabelText(/^ТН ВЭД/).map((one) => (one as HTMLInputElement).value)).not.toContain(''))
  set(circulation().getByLabelText('Регистрационный номер ДТ'), '55403/241226/0012345')
  set(circulation().getByLabelText(/^Дата и время решения/), '2026-12-24T16:20')
  circulation().getAllByLabelText(/^№ товара в ДТ/).forEach((field, index) => set(field, String(index + 1)))
  await actor.click(circulation().getByRole('button', { name: `Ввести в оборот · ${codes}` }))
}
const circulated = (sourceRows: number[]): CirculationDetails => ({
  declaration: { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' },
  document: { ...CERTIFICATE, issuedAt: '2025-07-10' },
  goods: sourceRows.map((sourceRow, index) => ({ fileId: 5, sourceRow, sizes: '36–41', tnved: '6403911100', declarationItem: index + 1, originCountry: 'CN' })),
})
// Окно «Передать клиенту»: ИИН/БИН продавца запомнен, вписать ИИН/БИН покупателя и нажать кнопку с числом кодов. ACT — details,
// которые при этом уходят на сервер.
const handover = () => confirm('Передать клиенту')
const buyerBin = () => handover().getByLabelText('ИИН/БИН покупателя') as HTMLInputElement
async function handOverOpen(actor: ReturnType<typeof userEvent.setup>, codes: string) {
  fireEvent.change(buyerBin(), { target: { value: '987654321098' } })
  await actor.click(handover().getByRole('button', { name: `Передать клиенту · ${codes}` }))
}
const ACT: HandoverDetails = { sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }
// Итог диктору и кнопки шапки накладной, когда поверх открыто окно: у него свои status и «Ввести в оборот».
const pageStatus = () => details().querySelector('p.sr-only[role="status"]')?.textContent
const headButton = (name: string) => within(details()).getAllByRole('button', { name: stepName(name) }).find((one) => !one.closest('[role="dialog"]')) as HTMLButtonElement

describe('Приёмка импортёра: занятость — общая у всех накладных', () => {
  const taken = () => inWork(25, [part(1, { accepted: 180 })], { undoable: true })
  // Действие начато на странице накладной, импортёр открыл другую и вернулся.
  it.each<[string, ImporterShipment, () => Mock]>([
    ['Принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), () => accept],
    ['Отклонить', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), () => reject],
    ['Отменить приёмку', taken(), () => undo],
    ['Ввести в оборот', taken(), () => circulate],
  ])('«%s» идёт — кнопки другой накладной недоступны, у нажатой индикатор цел и после возвращения; кончилось — доступны, запрос один', async (label, bill, api) => {
    importerShipments.mockResolvedValue([bill, inWork(27, [part(1, { circulated: 180 })])])
    billRows.mockResolvedValue(RULED)
    let fail = (_: Error) => {}
    api().mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=25')
    await actor.click(pageButton(label))
    const dialog = within(screen.getByRole('dialog'))
    if (label === 'Отклонить') await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Брак')
    if (label === 'Ввести в оборот') await circulateOpen(actor, '180 кодов')
    else await actor.click(dialog.getByRole('button', { name: label }))
    const state = (name: string) => [pageButton(name).disabled, pageButton(name).getAttribute('aria-busy')]

    act(() => navigate('/marking/importer-shipments?id=27', { search: true }))
    expect(state('Передать клиенту')).toEqual([true, null])
    act(() => navigate('/marking/importer-shipments?id=25', { search: true }))
    expect(state(label)).toEqual([true, 'true'])

    await act(async () => fail(new Error('Нет связи')))
    await waitFor(() => expect(state(label)).toEqual([false, null]))
    expect(api()).toHaveBeenCalledTimes(1)
  })
})

describe('Приёмка импортёра: итог действия — в списке, если из накладной ушли', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(steps()) })
  const status = () => screen.getByRole('status').textContent

  it('передача начата в накладной, ушли в список — итог диктору, строка уже «Ждёт клиента»; открыли накладную и вернулись — старого итога нет', async () => {
    let finish = () => {}
    handOver.mockReturnValue(new Promise((resolve) => { finish = () => resolve(operation) }))
    const actor = await openAt('/marking/importer-shipments?id=27')
    await actor.click(pageButton('Передать клиенту'))
    await handOverOpen(actor, '180 кодов')
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([status(), groupOf(27)]).toEqual(['', 'Передайте клиенту'])

    importerShipments.mockResolvedValue(steps().map((one) => one.id === 27 ? inWork(27, [part(1, { clientWaiting: 180 })]) : one))
    await act(async () => finish())
    await waitFor(() => expect([status(), groupOf(27)]).toEqual(['Коды переданы клиенту', 'Ждёт клиента']))
    await actor.click(within(rowOf(27)).getByRole('link'))
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(status()).toBe('')
  })
})

describe('Приёмка импортёра: оборот и передача на странице накладной', () => {
  beforeEach(() => { billRows.mockResolvedValue(RULED) })
  const headBadge = () => details().querySelector('.mk-head-actions .badge')?.textContent
  const notes = () => [...details().querySelectorAll('.mk-bill-note')].map((one) => one.textContent)
  const at = (one: ImporterShipment) => { importerShipments.mockResolvedValue([one]); return openAt(`/marking/importer-shipments?id=${one.id}`) }
  const DONE = '180 100%', NONE = '0 0%', MINE = '0 0% — ваш ход'

  // Жёлтый этап — тот, для которого в шапке есть кнопка; шага нет — вместо кнопок итог плашкой.
  it.each<[string, ImporterShipment, string[], string[], string | undefined]>([
    ['ждёт приёмки', toImporter(26, 'sent', '2026-12-06T08:00:00Z'), [MINE, NONE, NONE], ['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'], undefined],
    ['принята', inWork(25, [part(1, { accepted: 180 })]), [DONE, MINE, NONE], ['Ввести в оборот · 180 кодов'], undefined],
    ['принята, приёмку можно отменить', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), [DONE, MINE, NONE], ['Отменить приёмку', 'Ввести в оборот · 180 кодов'], undefined],
    ['введена в оборот', inWork(25, [part(1, { circulated: 180 })]), [DONE, DONE, MINE], ['Передать клиенту · 180 кодов'], undefined],
    ['ждёт клиента', inWork(25, [part(1, { clientWaiting: 180 })]), [DONE, DONE, NONE], [], 'Ждёт клиента'],
    ['у клиента', inWork(25, [part(1, { handed: 180 })]), [DONE, DONE, DONE], [], 'У клиента'],
    ['вернул клиент', inWork(25, [part(1, { circulated: 180, returned: RETURNED })]), [DONE, DONE, MINE], ['Передать клиенту · 180 кодов'], undefined],
    ['старый сервер, progress нет', inWork(25, null), [DONE, NONE, NONE], [], 'Принято'],
    ['отклонена', toImporter(29, 'rejected', '2026-12-09T08:00:00Z'), [NONE, NONE, NONE], [], 'Отклонено'],
  ])('%s: ход, кнопки и статус в шапке; строка одна — галочек нет', async (_, one, stages, names, label) => {
    await at(one)
    expect(strip()).toEqual(stages)
    expectButtons(names)
    expect(headBadge()).toBe(label)
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
  })

  it('статус строки — её шаг жёлтой плашкой или где её коды; под ним — чей клиент, что вернул клиент — красным; галочки — у строк с шагом', async () => {
    const none = { note: 'Не приехала' }
    await at(inWork(25, [part(1, { accepted: 10 }), part(2, { circulated: 10 }), part(3, { clientWaiting: 10 }), part(4, { handed: 10 }), part(5, { circulated: 10, returned: { ...RETURNED, count: 10 } }), part(6, { accepted: 60 })],
      { items: [...[1, 2, 3, 4, 5].map((n) => item(5, n, 10)), item(5, 6, 100, { status: 'accepted', missing: 40, ...none }), item(5, 7, 5, { status: 'rejected', ...none })], codeCount: 155 }))
    expect([1, 2, 3, 4, 5, 6, 7].map(stage)).toEqual([
      ['Введите в оборот', 'warn', null], ['Передайте клиенту', 'warn', null], ['Ждёт клиента', '', null], ['У клиента', 'ok', null], ['Передайте клиенту', 'warn', null],
      // Подсказка о недостаче остаётся и у строки с шагом.
      ['Введите в оборот', 'warn', 'Приехало не всё: нет 40 кодов. Причина: «Не приехала»'], ['Не приехало', 'error', 'Причина: «Не приехала»'],
    ])
    expect([1, 2, 3, 4, 5, 6, 7].map(rowNote)).toEqual([
      ['', false], ['ИП Сёмин', false], ['ИП Сёмин', false], ['ИП Сёмин', false], ['Клиент вернул 10 кодов. Причина: «Брак»', true], ['', false], ['', false],
    ])
    expect(within(lines()).getAllByRole('checkbox').map((one) => one.getAttribute('aria-label'))).toEqual(['Выбрать все строки с шагом', 'Выбрать строку 1', 'Выбрать строку 2', 'Выбрать строку 5', 'Выбрать строку 6'])
    expect(lines().className).toBe('sheet mk-table mk-has-marks mk-pick')
    // Шаги — оба: кнопка на каждый, зелёная — самый ранний; жёлтые — оба этапа.
    expect(strip()).toEqual(['110 71%', '40 26% — ваш ход', '10 6% — ваш ход'])
    expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 70 кодов'])
    expect(['Передать клиенту', 'Ввести в оборот'].map((name) => pageButton(name).classList.contains('secondary'))).toEqual([true, false])
    expect(headBadge()).toBeUndefined()
    // Что вернул клиент — у строки, сверху не повторяется.
    expect(notes()).toEqual(['Непринятые коды вернулись логистике.Не приехало: строка 6: 40 кодов; строка 7 целиком. Причина: «Не приехала».'])
  })

  it('под статусом переданной строки — кому коды ушли (recipient); часть ещё пора передать или получатель не известен — клиент заказа', async () => {
    const own = { clientName: 'Тест Клиент', recipient: 'Другой Клиент' }
    await at(inWork(25, [part(1, { ...own, clientWaiting: 10 }), part(2, { ...own, handed: 10 }), part(3, { ...own, circulated: 4, handed: 6 }), part(4, { ...own, handed: 10, recipient: '' }), part(5, { ...own, circulated: 10, recipient: '' })],
      { items: [1, 2, 3, 4, 5].map((n) => item(5, n, 10)), codeCount: 50 }))
    expect([1, 2, 3, 4, 5].map((n) => [stage(n)[0], ...rowNote(n)])).toEqual([
      ['Ждёт клиента', 'Другой Клиент', false], ['У клиента', 'Другой Клиент', false], ['Передайте клиенту', 'Тест Клиент', false], ['У клиента', 'Тест Клиент', false], ['Передайте клиенту', 'Тест Клиент', false],
    ])
  })

  describe('номер накладной клиенту — под статусом переданной строки', () => {
    const toClient = (id: number, sourceRow: number, extra: Partial<ClientShipment> = {}): ClientShipment => ({
      id, status: 'sent', note: '', rejectedBySystem: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false, clientId: 5, clientName: 'ИП Сёмин', clientDeleted: false,
      codeCount: 10, createdAt: '2026-12-20T08:05:00', decidedAt: null, items: [item(5, sourceRow, 10)], ...extra,
    })
    const own = () => inWork(25, [part(1, { clientWaiting: 10 }), part(2, { handed: 10 }), part(3, { circulated: 10 }), part(4, { handed: 10 })],
      { items: [1, 2, 3, 4].map((n) => item(5, n, 10)), codeCount: 40 })
    const notes = () => [1, 2, 3, 4].map((n) => rowNote(n)[0])

    it('ждущей и принятой; отклонённая, другой накладной логистики и другой строки — не в счёт; кнопок отзыва у импортёра нет', async () => {
      vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([
        toClient(7178, 1, { importerShipmentId: 25 }), toClient(7179, 2, { status: 'accepted' }), toClient(7180, 2, { status: 'accepted', importerShipmentId: 25 }),
        toClient(7181, 1, { status: 'rejected', importerShipmentId: 25 }), toClient(7182, 4, { importerShipmentId: 24 }), toClient(7183, 3, { importerShipmentId: 25 }),
      ])
      await at(own())
      expect(vi.mocked(clientShipmentsApi.shipments).mock.calls).toEqual([[undefined]])
      expect(notes()).toEqual(['ИП Сёмин · накладная № 7178', 'ИП Сёмин · накладные № 7179, 7180', 'ИП Сёмин', 'ИП Сёмин'])
      expect(within(details()).queryByRole('button', { name: /^Отозвать/ })).toBeNull()
    })

    it('накладные клиенту не загрузились — «Приёмка» работает без номеров, ошибки нет', async () => {
      vi.mocked(clientShipmentsApi.shipments).mockRejectedValue(new Error('Сеть недоступна'))
      await at(own())
      await act(async () => {})
      expect(notes()).toEqual(['ИП Сёмин', 'ИП Сёмин', 'ИП Сёмин', 'ИП Сёмин'])
      expect(screen.queryByText('Сеть недоступна')).toBeNull()
    })
  })

  describe('шаг с отмеченными строками', () => {
    // Три строки: две не введены в оборот, третья уже введена.
    const three = (progress: BillProgress[]) => inWork(30, progress, { codeCount: 200, items: [item(5, 1, 120), item(5, 2, 60), item(5, 3, 20)] })
    const start = () => three([part(1, { accepted: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])
    const box = (name: string) => within(lines()).getByRole('checkbox', { name }) as HTMLInputElement
    const chip = () => details().querySelector('.mk-head-actions .chip')?.textContent ?? null
    const picked = () => within(lines()).getAllByRole('row').slice(1).map((row) => row.classList.contains('mk-picked'))

    it('ничего не отмечено — кнопки на все строки шага; отмечена строка — кнопка, окно и запрос только про неё; после шага отметки сняты, итог — диктору', async () => {
      circulate.mockResolvedValue(operation)
      const actor = await at(start())
      expect(strip()).toEqual(['200 100%', '20 10% — ваш ход', '0 0% — ваш ход'])
      expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 180 кодов'])
      expect(chip()).toBeNull()

      await actor.click(box('Выбрать строку 1'))
      expect(chip()).toBe('Выбрано: 1 строка')
      expect(picked()).toEqual([true, false, false])
      expectButtons(['Снять выбор', 'Ввести в оборот · 120 кодов'])

      await actor.click(pageButton('Ввести в оборот'))
      expect(circulation().getByText('Накладная № 30 · 1 строка · 120 кодов')).toBeTruthy()
      importerShipments.mockResolvedValue([three([part(1, { circulated: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])])
      await circulateOpen(actor, '120 кодов')

      // Накладная на том же шаге (вторая строка не введена) — итог всё равно объявлен.
      await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe('Коды введены в оборот'))
      expect(circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 120 }], expect.stringMatching(/./), circulated([1]), undefined]])
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(handOver).not.toHaveBeenCalled()
      expect([chip(), picked()]).toEqual([null, [false, false, false]])
      expectButtons(['Передать клиенту · 140 кодов', 'Ввести в оборот · 60 кодов'])
      expect([1, 2, 3].map((n) => stage(n)[0])).toEqual(['Передайте клиенту', 'Введите в оборот', 'Передайте клиенту'])
    })

    it('отмечены строки на разных шагах — кнопка на каждый шаг, каждая — про свои строки; передача отмеченной — handOver с её кодами, накладная остаётся на шаге «Ввести в оборот»', async () => {
      handOver.mockResolvedValue(operation)
      const actor = await at(start())
      await actor.click(box('Выбрать строку 2'))
      await actor.click(box('Выбрать строку 3'))
      expect(chip()).toBe('Выбрано: 2 строки')
      expectButtons(['Снять выбор', 'Передать клиенту · 20 кодов', 'Ввести в оборот · 60 кодов'])

      await actor.click(pageButton('Передать клиенту'))
      expect(handover().getByText('Накладная № 30 · 1 строка · 20 кодов')).toBeTruthy()
      importerShipments.mockResolvedValue([three([part(1, { accepted: 120 }), part(2, { accepted: 60 }), part(3, { clientWaiting: 20 })])])
      await handOverOpen(actor, '20 кодов')

      await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe('Коды переданы клиенту'))
      expect(handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 3, count: 20 }], expect.stringMatching(/./), ACT, undefined]])
      expect(circulate).not.toHaveBeenCalled()
      // Нажатой кнопки больше нет — фокус на странице накладной.
      await waitFor(() => expect(document.activeElement).toBe(details()))
      expectButtons(['Ввести в оборот · 180 кодов'])
      expect([stage(3)[0], rowNote(3)[0], chip()]).toEqual(['Ждёт клиента', 'ИП Сёмин', null])
    })

    it('галочка шапки отмечает все строки с шагом и снимает их, крестик плашки — тоже; «Отмена» в окне отметок не снимает', async () => {
      const actor = await at(start())
      const all = () => box('Выбрать все строки с шагом')
      await actor.click(box('Выбрать строку 2'))
      expect([all().checked, all().indeterminate]).toEqual([false, true])
      await actor.click(all())
      expect([all().checked, all().indeterminate, chip(), picked()]).toEqual([true, false, 'Выбрано: 3 строки', [true, true, true]])
      await actor.click(all())
      expect([chip(), picked()]).toEqual([null, [false, false, false]])

      await actor.click(box('Выбрать строку 1'))
      await actor.click(pageButton('Ввести в оборот'))
      await actor.click(circulation().getByRole('button', { name: 'Отмена' }))
      expect([chip(), circulate.mock.calls]).toEqual(['Выбрано: 1 строка', []])
      await actor.click(within(details()).getByRole('button', { name: 'Снять выбор' }))
      expect(chip()).toBeNull()
      expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 180 кодов'])
      // Плашки с крестиком больше нет — фокус не потерян: на галочке шапки таблицы.
      expect(document.activeElement).toBe(all())
    })

    it('пока идёт шаг — галочки недоступны; шаг не прошёл (409: строку уже ввели в оборот в другой вкладке) — окна нет, ошибка — тостом, отметка на месте, кнопка — про неё же, итога нет', async () => {
      let fail = (_: Error) => {}
      circulate.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
      const actor = await at(start())
      await actor.click(box('Выбрать строку 1'))
      await actor.click(pageButton('Ввести в оборот'))
      await circulateOpen(actor, '120 кодов')
      expect((within(lines()).getAllByRole('checkbox') as HTMLInputElement[]).map((one) => one.disabled)).toEqual([true, true, true, true])

      // Кодов «не в обороте» в перечитанном списке стало меньше, но шаг не прошёл — «Коды введены в оборот» не объявляется.
      importerShipments.mockResolvedValue([three([part(1, { circulated: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])])
      await act(async () => fail(Object.assign(new Error('Кодов, не введённых в оборот, меньше, чем вы выбрали'), { status: 409 })))
      expect(await screen.findByText('Кодов, не введённых в оборот, меньше, чем вы выбрали')).toBeTruthy()
      await waitFor(() => expect(box('Выбрать строку 1').disabled).toBe(false))
      // Вводить отмеченной строке больше нечего: окно закрылось само.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect([chip(), picked(), within(details()).getByRole('status').textContent]).toEqual(['Выбрано: 1 строка', [true, false, false], ''])
      // Отмеченная строка теперь на следующем шаге: кнопка — про неё, а не про все строки накладной.
      expectButtons(['Снять выбор', 'Передать клиенту · 120 кодов'])
    })

    it('отмечена одна строка — в окне только она, под своим номером; отказ сервера (400) остаётся в окне, данные на месте; повтор прошёл — окно закрыто, в запросе только эта строка', async () => {
      circulate.mockRejectedValueOnce(Object.assign(new Error('Укажите дату регистрации ДТ'), { status: 400 })).mockResolvedValue(operation)
      const actor = await at(start())
      await actor.click(box('Выбрать строку 2'))
      await actor.click(pageButton('Ввести в оборот'))
      expect(circulation().getAllByLabelText(/^ТН ВЭД/).map((one) => one.getAttribute('aria-label'))).toEqual(['ТН ВЭД, строка 2'])
      await circulateOpen(actor, '60 кодов')

      await waitFor(() => expect(circulation().getByRole('alert').textContent).toBe('Укажите дату регистрации ДТ'))
      // Тоста нет: сообщение одно — в окне.
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      const again = () => circulation().getByRole('button', { name: 'Ввести в оборот · 60 кодов' }) as HTMLButtonElement
      await waitFor(() => expect(again().disabled).toBe(false))
      expect(['Регистрационный номер ДТ', /^Дата и время решения/, '№ товара в ДТ, строка 2'].map((label) => (circulation().getByLabelText(label) as HTMLInputElement).value))
        .toEqual(['55403/241226/0012345', '2026-12-24T16:20', '1'])

      await actor.click(again())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      const request = [30, [{ fileId: 5, sourceRow: 2, count: 60 }], expect.stringMatching(/./), circulated([2]), undefined]
      expect(circulate.mock.calls).toEqual([request, request])
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('ответ потерян, а шаг прошёл: отмеченная строка ушла дальше — отметка остаётся, кнопки шага нет (а не «все строки»); сняли выбор — кнопки на все строки', async () => {
      handOver.mockRejectedValue(Object.assign(new Error('Сбой'), { status: 502 }))
      vi.mocked(importerStockApi.handOverByKey).mockRejectedValue(new Error('Нет связи'))
      const actor = await at(start())
      await actor.click(box('Выбрать строку 3'))
      await actor.click(pageButton('Передать клиенту'))
      importerShipments.mockResolvedValue([three([part(1, { accepted: 120 }), part(2, { clientWaiting: 60 }), part(3, { clientWaiting: 20 })])])
      await handOverOpen(actor, '20 кодов')

      expect(await screen.findByText('Сбой')).toBeTruthy()
      await waitFor(() => expect(stage(3)[0]).toBe('Ждёт клиента'))
      // Передавать отмеченной строке больше нечего: окно закрылось само, ошибка — тостом.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect([chip(), picked(), box('Выбрать строку 3').checked]).toEqual(['Выбрано: 1 строка', [false, false, true], true])
      expectButtons(['Снять выбор'])
      expect(within(details()).getByRole('status').textContent).toBe('')

      // Шаг остался у одной строки: галочек больше нет — фокус на странице накладной, а не потерян.
      await actor.click(within(details()).getByRole('button', { name: 'Снять выбор' }))
      expectButtons(['Ввести в оборот · 120 кодов'])
      expect([within(lines()).queryByRole('checkbox'), document.activeElement]).toEqual([null, details()])
    })

    it('строка с кодами сразу на двух шагах — кнопка на каждый шаг со своими кодами, статус строки — ранний шаг; строка одна — галочек нет', async () => {
      handOver.mockResolvedValue(operation)
      const actor = await at(inWork(25, [part(1, { accepted: 20, circulated: 40, clientWaiting: 120 })]))
      expectButtons(['Передать клиенту · 40 кодов', 'Ввести в оборот · 20 кодов'])
      expect([stage(1)[0], rowNote(1)[0], within(lines()).queryByRole('checkbox')]).toEqual(['Введите в оборот', 'ИП Сёмин', null])
      await actor.click(pageButton('Передать клиенту'))
      await handOverOpen(actor, '40 кодов')
      expect(handOver.mock.calls).toEqual([[25, [{ fileId: 5, sourceRow: 1, count: 40 }], expect.stringMatching(/./), ACT, undefined]])
    })
  })

  // Есть шаг — в шапке его кнопка (плашки нет), этап «Принято» — по приехавшим кодам.
  it.each<[string, Partial<BillProgress>, string | undefined, string[], string]>([
    ['принята', { accepted: 60 }, undefined, ['Ввести в оборот · 60 кодов'], 'Принятые коды у вас, остальные'],
    ['введена в оборот', { circulated: 60 }, undefined, ['Передать клиенту · 60 кодов'], 'Принятые коды у вас, остальные'],
    ['ждёт клиента', { clientWaiting: 60 }, 'Ждёт клиента', [], 'Непринятые коды'],
    ['у клиента', { handed: 60 }, 'У клиента', [], 'Непринятые коды'],
  ])('недостача видна на каждом шаге: %s', async (_, extra, label, names, who) => {
    await at(inWork(25, [part(1, extra)], { items: [item(5, 1, 100, { status: 'accepted', missing: 40, missingBoxes: ['15271-002'], note: 'Не приехала' })], codeCount: 100 }))
    expect(headBadge()).toBe(label)
    expectButtons(names)
    expect(strip()[0]).toBe('60 60%')
    expect(notes()).toEqual([`${who} вернулись логистике.Не приехало: 15271-002. Причина: «Не приехала».`])
    expect(cells()[0][2]).toBe('60 из 100')
  })

  // answer — как ответить на вопрос или заполнить окно шага.
  it.each<[string, ImporterShipment, string, (actor: ReturnType<typeof userEvent.setup>) => Promise<void>, ImporterShipment, string]>([
    ['принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), 'Принять', (actor) => actor.click(confirm('Принять накладную № 25?').getByRole('button', { name: 'Принять' })), inWork(25, [part(1, { accepted: 180 })]), 'Передача принята'],
    ['ввести в оборот', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), 'Ввести в оборот', (actor) => circulateOpen(actor, '180 кодов'), inWork(25, [part(1, { circulated: 180 })]), 'Коды введены в оборот'],
    ['передать', inWork(25, [part(1, { circulated: 180 })]), 'Передать клиенту', (actor) => handOverOpen(actor, '180 кодов'), inWork(25, [part(1, { handed: 180 })]), 'Коды переданы клиенту'],
  ])('%s: накладная остаётся открытой, фокус — на ней (не на следующей кнопке), итог — диктору', async (_, before, label, answer, after, done) => {
    const actor = await at(before)
    expect(within(details()).getByRole('status').textContent).toBe('')
    await actor.click(pageButton(label))
    importerShipments.mockResolvedValue([after])
    await answer(actor)
    await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe(done))
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).queryByRole('button', { name: stepName(label) })).toBeNull()
    expect([accept, circulate, handOver].flatMap((one) => one.mock.calls.map(([id]) => id))).toEqual([25])
    expect(address()).toBe('/marking/importer-shipments?id=25')
  })

  it('весь путь накладной — на её странице: принять, ввести в оборот, передать — каждый раз вопрос или окно, запрос по этой накладной и перечитанный список; в таблице она уже «Ждёт клиента»', async () => {
    let own = toImporter(30, 'sent', '2026-12-10T08:00:00Z', { codeCount: 180, items: [item(5, 1, 120), item(5, 2, 60)] })
    const other = inWork(25, [part(7, { accepted: 9, circulated: 9 })])
    importerShipments.mockImplementation(async () => [other, own])
    const move = (one: number, two: number, key: 'accepted' | 'circulated' | 'clientWaiting') => { own = { ...own, status: 'accepted', progress: [part(1, { [key]: one }), part(2, { [key]: two })] } }
    accept.mockImplementation(async () => { move(120, 60, 'accepted'); return own })
    circulate.mockImplementation(async () => { move(120, 60, 'circulated'); return operation })
    handOver.mockImplementation(async () => { move(120, 60, 'clientWaiting'); return operation })
    const actor = await openAt('/marking/importer-shipments?id=30')
    // Кнопка следующего шага — когда прошлый закончился и список перечитан.
    const next = async (name: string) => { await waitFor(() => expect(pageButton(name).disabled).toBe(false)); await actor.click(pageButton(name)) }

    await acceptOpen(actor)
    await next('Ввести в оборот')
    expect(circulation().getByText('Накладная № 30 · 2 строки · 180 кодов')).toBeTruthy()
    await circulateOpen(actor, '180 кодов')
    await next('Передать клиенту')
    expect(handover().getByText('Накладная № 30 · 2 строки · 180 кодов')).toBeTruthy()
    expect([handover().getByText('ТОО Импорт'), handover().getByText('ИП Сёмин')]).toHaveLength(2)
    // Не заполнено — что осталось; заполнено — кому уйдут коды и что будет дальше.
    expect(handover().getByRole('status').textContent).toBe('Осталось заполнить: ИИН/БИН покупателя')
    fireEvent.change(buyerBin(), { target: { value: '987654321098' } })
    expect(handover().getByRole('status').textContent).toBe('Клиент — «ИП Сёмин». Если ошиблись, клиент может отклонить накладную — коды вернутся к вам. Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.')
    await handOverOpen(actor, '180 кодов')
    await waitFor(() => expect(headBadge()).toBe('Ждёт клиента'))

    const all = [{ fileId: 5, sourceRow: 1, count: 120 }, { fileId: 5, sourceRow: 2, count: 60 }]
    expect(accept.mock.calls).toEqual([[30, 180]])
    expect(circulate.mock.calls).toEqual([[30, all, expect.stringMatching(/./), circulated([1, 2]), undefined]])
    expect(handOver.mock.calls).toEqual([[30, all, expect.stringMatching(/./), ACT, undefined]])
    expect(importerShipments).toHaveBeenCalledTimes(4)
    expectButtons([])

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(groups()).toEqual(['Введите в оборот: 1', 'Ждёт клиента: 1'])
    expect([groupOf(30), step(30)[1]?.[0], stagesOf(30)]).toEqual(['Ждёт клиента', 'ИП Сёмин', ['180 100%', '180 100%', '0 0%']])
  })

  it.each<[string, Partial<BillProgress>]>([['Ввести в оборот', { accepted: 180 }], ['Передать клиенту', { circulated: 180 }]])('«%s»: «Отмена» — ни запроса, ни перечитывания', async (label, where) => {
    const actor = await at(inWork(25, [part(1, where)]))
    await actor.click(pageButton(label))
    await actor.click(confirm(label).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([circulate, handOver].map((one) => one.mock.calls)).toEqual([[], []])
    expect(importerShipments).toHaveBeenCalledTimes(1)
    expect(pageButton(label).disabled).toBe(false)
  })

  it('окно «Ввести в оборот» закрыли (Esc) и открыли снова — введённое на месте', async () => {
    const actor = await at(inWork(25, [part(1, { accepted: 180 })]))
    await actor.click(pageButton('Ввести в оборот'))
    fireEvent.change(circulation().getByLabelText('Регистрационный номер ДТ'), { target: { value: '55403/241226/0012345' } })
    await actor.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await actor.click(pageButton('Ввести в оборот'))
    expect(['Регистрационный номер ДТ', 'Код таможенного органа'].map((label) => (circulation().getByLabelText(label) as HTMLInputElement).value)).toEqual(['55403/241226/0012345', '55403'])
  })

  it('пока идёт ввод в оборот — недоступна и «Отменить приёмку»; ошибка (409) — в окне, а не тостом, итога нет, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    circulate.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await at(inWork(25, [part(1, { accepted: 180 })], { undoable: true }))
    await actor.click(pageButton('Ввести в оборот'))
    await circulateOpen(actor, '180 кодов')
    const state = () => ['Отменить приёмку', 'Ввести в оборот'].map(headButton).map((one) => [one.disabled, one.getAttribute('aria-busy')])
    expect(state()).toEqual([[true, null], [true, 'true']])

    await act(async () => fail(Object.assign(new Error('Коды уже введены'), { status: 409 })))
    await waitFor(() => expect(state()).toEqual([[false, null], [false, null]]))
    expect(screen.getAllByRole('alert').map((one) => [one.textContent, one.closest('[role="dialog"]') !== null])).toEqual([['Коды уже введены', true]])
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(pageStatus()).toBe('')
  })
})

// Администратор действует за отключённого импортёра (?importer=): вводит его коды в оборот и передаёт клиенту; решения по
// накладным (принять, отклонить, отменить приёмку) ему закрыты.
describe('Приёмка отключённого импортёра: администратор', () => {
  const admin: User = { id: 1, name: 'Админ', email: 'admin@example.com', role: 'admin' }
  const employees = vi.mocked(employeesApi.list)
  const employee = (extra: Partial<Employee> = {}): Employee =>
    ({ id: 9, name: 'Пётр', email: 'importer@example.com', role: 'importer', company: 'ТОО Импорт', disabled: true, createdAt: '2026-12-01', estimateCount: 0, ...extra })
  const HIS = `${LIST}?importer=9`
  const at = (one: ImporterShipment) => { importerShipments.mockResolvedValue([one]); return openAt(`${HIS}&id=${one.id}`, admin) }
  const text = (name: string) => `Приёмка импортёра ${name}: он отключён, вы действуете за него`
  beforeEach(() => {
    importerShipments.mockResolvedValue(steps())
    billRows.mockResolvedValue(RULED)
    employees.mockResolvedValue([employee({ id: 8, company: 'ТОО Другой' }), employee()])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([])
  })

  it('накладные запрашиваются с id импортёра; над списком — за кого действует администратор', async () => {
    await openAt(HIS, admin)
    expect(await screen.findByText(text('«ТОО Импорт»'))).toBeTruthy()
    expect(importerShipments.mock.calls).toEqual([[9]])
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Приёмка')
    expect(numbers()).toEqual(['26', '25', '27', '24', '23'])
  })

  it.each<[string, () => Promise<Employee[]>, string]>([
    ['компании нет — имя', async () => [employee({ company: '' })], '«Пётр»'],
    ['среди сотрудников его нет — номер', async () => [employee({ id: 8 })], '№ 9'],
    ['сотрудники не загрузились — номер', async () => { throw new Error('Сеть недоступна') }, '№ 9'],
  ])('%s', async (_, answer, name) => {
    employees.mockImplementation(answer)
    await openAt(HIS, admin)
    expect(await screen.findByText(text(name))).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('сервер не отдал накладные (импортёр действующий) — его ответ, без «он отключён»; «Повторить» — снова с id импортёра', async () => {
    importerShipments.mockRejectedValueOnce(new Error('Импортёр не отключён'))
    const actor = await openAt(HIS, admin)
    await act(async () => {})
    expect(screen.getByRole('alert').textContent).toContain('Импортёр не отключён')
    expect(screen.queryByText(/вы действуете за него/)).toBeNull()

    await actor.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText(text('«ТОО Импорт»'))).toBeTruthy()
    expect(importerShipments.mock.calls).toEqual([[9], [9]])
  })

  it('importer остаётся в адресе: выбор места, накладная и возврат в список', async () => {
    const actor = await openAt(HIS, admin)
    await actor.click(segment('У импортёра, в обороте'))
    expect([address(), numbers()]).toEqual([`${HIS}&place=handover`, ['27', '24']])
    await actor.click(within(rowOf(27)).getByRole('link', { name: '№ 27' }))
    expect(address()).toBe(`${HIS}&id=27&place=handover`)
    expect(within(details()).getByRole('heading', { level: 1, name: 'Накладная № 27' })).toBeTruthy()
    expect(within(details()).getByText(text('«ТОО Импорт»'))).toBeTruthy()

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([address(), chosen(), numbers()]).toEqual([`${HIS}&place=handover`, ['У импортёра, в обороте'], ['27', '24']])
  })

  it('накладной нет — «Накладная не найдена», назад — в «Приёмку» того же импортёра', async () => {
    await openAt(`${HIS}&id=999`, admin)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe(HIS)
  })

  it('перешли к другому импортёру — его накладные и его название, прежних нет', async () => {
    await openAt(HIS, admin)
    await screen.findByText(text('«ТОО Импорт»'))
    importerShipments.mockResolvedValue([inWork(35, [part(1, { accepted: 180 })])])
    act(() => navigate(`${LIST}?importer=8`, { search: true }))
    expect(await screen.findByText(text('«ТОО Другой»'))).toBeTruthy()
    expect(screen.queryByText(text('«ТОО Импорт»'))).toBeNull()
    expect([importerShipments.mock.calls, numbers()]).toEqual([[[9], [8]], ['35']])
  })

  // Те же накладные у самого импортёра — с кнопками решения («Приёмка импортёра: оборот и передача на странице накладной»).
  it.each<[string, ImporterShipment, string[]]>([
    ['ждёт приёмки', toImporter(26, 'sent', '2026-12-06T08:00:00Z'), []],
    ['принята, приёмку можно отменить', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), ['Ввести в оборот · 180 кодов']],
    ['принята без логистики, можно вернуть в заказ', inWork(25, [part(1, { accepted: 180 })], { undoable: true, direct: true }), ['Ввести в оборот · 180 кодов']],
    ['введена в оборот', inWork(25, [part(1, { circulated: 180 })]), ['Передать клиенту · 180 кодов']],
    ['вернул клиент', inWork(25, [part(1, { circulated: 180, returned: RETURNED })]), ['Передать клиенту · 180 кодов']],
    ['ждёт клиента', inWork(25, [part(1, { clientWaiting: 180 })]), []],
    ['отклонена', toImporter(29, 'rejected', '2026-12-09T08:00:00Z'), []],
  ])('%s: из кнопок — только ввод в оборот и передача клиенту', async (_, one, names) => {
    await at(one)
    expectButtons(names)
  })

  it('ввод в оборот и передача — с id импортёра, список после каждого шага перечитан с ним же', async () => {
    let own = inWork(25, [part(1, { accepted: 180 })])
    importerShipments.mockImplementation(async () => [own])
    circulate.mockImplementation(async () => { own = inWork(25, [part(1, { circulated: 180 })]); return operation })
    handOver.mockImplementation(async () => { own = inWork(25, [part(1, { clientWaiting: 180 })]); return operation })
    const actor = await openAt(`${HIS}&id=25`, admin)

    await actor.click(pageButton('Ввести в оборот'))
    await circulateOpen(actor, '180 кодов')
    await waitFor(() => expect(pageButton('Передать клиенту').disabled).toBe(false))
    expect(pageStatus()).toBe('Коды введены в оборот')
    await actor.click(pageButton('Передать клиенту'))
    await handOverOpen(actor, '180 кодов')
    await waitFor(() => expect(pageStatus()).toBe('Коды переданы клиенту'))

    const items = [{ fileId: 5, sourceRow: 1, count: 180 }]
    expect(circulate.mock.calls).toEqual([[25, items, expect.stringMatching(/./), circulated([1]), 9]])
    expect(handOver.mock.calls).toEqual([[25, items, expect.stringMatching(/./), ACT, 9]])
    expect(importerShipments.mock.calls).toEqual([[9], [9], [9]])
    expect(address()).toBe(`${HIS}&id=25`)
    expectButtons([])
  })

  it('строки заказа и фото — с id импортёра', async () => {
    billRows.mockResolvedValue({ ...RULED, rows: RULED.rows.map((row) => ({ ...row, photo: 'data:image/png;base64,AAAA' })) })
    vi.mocked(importerShipmentsApi.photoUrl).mockReturnValue('/photo')
    const actor = await at(inWork(25, [part(1, { accepted: 180 })]))
    await actor.click(await within(lines()).findByRole('button', { name: 'Фото строки 1' }))
    expect(billRows.mock.calls).toEqual([[25, 9]])
    expect(vi.mocked(importerShipmentsApi.photoUrl)).toHaveBeenLastCalledWith(25, 5, 1, 9)
  })

  it('сам импортёр с ?importer= в адресе — своя «Приёмка»: запросы без id, без пояснения, с кнопками решения', async () => {
    const actor = await openAt(`${LIST}?importer=8`)
    await act(async () => {})
    expect(importerShipments.mock.calls).toEqual([[undefined]])
    expect(employees).not.toHaveBeenCalled()
    expect(screen.queryByText(/вы действуете за него/)).toBeNull()

    await actor.click(within(rowOf(26)).getByRole('link', { name: '№ 26' }))
    expect(address()).toBe(`${LIST}?id=26`)
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'])
    expect(billRows.mock.calls).toEqual([[26]])
  })

  // Одни и те же накладные: администратору подписи — про импортёра, самому импортёру — «у вас», «вами».
  describe.each([
    ['администратор', admin, HIS, { to: 'к импортёру', At: 'У импортёра', at: 'у импортёра', by: 'импортёром', wrong: 'накладную можно отозвать, пока клиент её не принял.' }],
    ['сам импортёр', importer, LIST, { to: 'к вам', At: 'У вас', at: 'у вас', by: 'вами', wrong: 'клиент может отклонить накладную — коды вернутся к вам.' }],
  ])('подписи: %s', (_, user, base, words) => {
    const open = (one: ImporterShipment) => { importerShipments.mockResolvedValue([one]); return openAt(`${base}${base === LIST ? '?' : '&'}id=${one.id}`, user) }

    it('полоса «Где товар», путь и строки раскрытых накладных', async () => {
      importerShipments.mockResolvedValue(placed())
      const actor = await openAt(base, user)
      expect(segments().map((one) => one.querySelector('.mkl-place-title')?.textContent))
        .toEqual([`Едет ${words.to}`, `${words.At}, не в обороте`, `${words.At}, в обороте`, 'Ждёт клиента', 'У клиента'])
      await actor.click(group('Отклонено'))
      for (const id of [36, 33, 39]) await actor.click(opener(id))
      expect([0, 1, 2].map((index) => path(index).map(([label]) => label))).toEqual([
        [`Принято ${words.by}`, 'Введено в оборот: 1', 'У клиента: 1'], [`Принято ${words.by}`, 'Введено в оборот: 1', 'Клиент вернул: 1'], [`Отклонено ${words.by}: 1`],
      ])
      expect([36, 33].map((id) => lineCells(id).map((row) => row[4]))).toEqual([
        [`${words.At}, не в обороте`, `${words.At}, в обороте: 30 | ИП Сёмин | У клиента: 50 | Ким`], [`Вернул клиент | ${words.at}, в обороте · Брак`],
      ])
    })

    it('окно «Передать клиенту» — что делать, если ошиблись', async () => {
      const actor = await open(inWork(25, [part(1, { circulated: 180 })]))
      await actor.click(pageButton('Передать клиенту'))
      fireEvent.change(buyerBin(), { target: { value: '987654321098' } })
      expect(handover().getByRole('status').textContent)
        .toBe(`Клиент — «ИП Сёмин». Если ошиблись, ${words.wrong} Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.`)
    })

    it('накладная принята не вся — у кого принятые коды', async () => {
      await open(inWork(25, [part(1, { accepted: 60 })], { items: [item(5, 1, 100, { status: 'accepted', missing: 40, note: 'Не приехала' })], codeCount: 100 }))
      expect(within(details()).getByText(`Принятые коды ${words.at}, остальные вернулись логистике.`)).toBeTruthy()
    })
  })

  // Ждущую накладную клиенту отключённого импортёра отзывает администратор — со страницы накладной логистики, коды которой в ней.
  describe('отзыв накладной клиенту', () => {
    const clientBills = vi.mocked(clientShipmentsApi.shipments)
    const recall = vi.mocked(clientShipmentsApi.recall)
    const toClient = (id: number, status: ClientShipment['status'] = 'sent', items = [item(5, 1, 180)], extra: Partial<ClientShipment> = {}): ClientShipment => ({
      id, status, note: '', rejectedBySystem: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false, clientId: 5, clientName: 'ИП Сёмин', clientDeleted: false,
      codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: '2026-12-20T08:05:00', decidedAt: status === 'sent' ? null : '2026-12-20T20:00:00', items, ...extra,
    })
    const waiting = (count = 180) => inWork(25, [part(1, { clientWaiting: count })])
    const RECALL = 'Отозвать накладную № 41'
    const ask = () => confirm(`${RECALL}?`)
    const recallButtons = () => within(details()).queryAllByRole('button', { name: /^Отозвать/ })

    it('накладные клиенту запрашиваются с id импортёра; у ждущей с кодами этой накладной — кнопка с её номером', async () => {
      clientBills.mockResolvedValue([toClient(41)])
      await at(waiting())
      expect(clientBills.mock.calls).toEqual([[9]])
      expectButtons([RECALL])
    })

    it.each<[string, ImporterShipment, ClientShipment]>([
      ['клиент принял', waiting(), toClient(41, 'accepted')],
      ['клиент отклонил', waiting(), toClient(41, 'rejected')],
      ['в накладной клиенту другая строка того же заказа', waiting(), toClient(41, 'sent', [item(5, 2, 180)])],
      ['в накладной клиенту строка с тем же номером из другого заказа', waiting(), toClient(41, 'sent', [item(4, 1, 180)])],
      ['коды строки клиента не ждут', inWork(25, [part(1, { handed: 180 })]), toClient(41)],
      ['ждёт клиента другая строка этой накладной', inWork(25, [part(1, { handed: 180 }), part(2, { clientWaiting: 60 })], { items: [item(5, 1, 180), item(5, 2, 60)] }), toClient(41)],
    ])('%s — кнопки отзыва нет', async (_, own, sent) => {
      clientBills.mockResolvedValue([sent])
      await at(own)
      expect(clientBills).toHaveBeenCalledTimes(1)
      expect(recallButtons()).toEqual([])
    })

    // importerShipmentId — из какой накладной логистики переданы коды: известна — строки не сверяются; нет её (или 0) — по строкам.
    const OTHER_ROW = [item(5, 2, 180)]
    it.each<[string, ClientShipment, string[]]>([
      ['передана из этой накладной, строки не совпали — кнопка есть', toClient(41, 'sent', OTHER_ROW, { importerShipmentId: 25 }), [RECALL]],
      ['передана из другой накладной, строки совпали — кнопки нет', toClient(41, 'sent', undefined, { importerShipmentId: 24 }), []],
      ['передана из этой накладной, но клиент уже принял — кнопки нет', toClient(41, 'accepted', undefined, { importerShipmentId: 25 }), []],
      ['из какой передана, не известно, строки совпали — кнопка есть', toClient(41), [RECALL]],
      ['из какой передана, не известно, строки не совпали — кнопки нет', toClient(41, 'sent', OTHER_ROW), []],
      ['номер накладной 0, строки совпали — кнопка есть', toClient(41, 'sent', undefined, { importerShipmentId: 0 }), [RECALL]],
    ])('%s', async (_, sent, names) => {
      clientBills.mockResolvedValue([sent])
      await at(waiting())
      expect(clientBills).toHaveBeenCalledTimes(1)
      expectButtons(names)
    })

    it('две ждущие накладные клиенту с кодами этой — две кнопки с их номерами; отзывается та, чью нажали', async () => {
      clientBills.mockResolvedValue([toClient(42, 'sent', [item(5, 2, 60)]), toClient(41, 'sent', [item(5, 1, 120)])])
      const actor = await at(inWork(25, [part(1, { clientWaiting: 120 }), part(2, { clientWaiting: 60 })], { items: [item(5, 1, 120), item(5, 2, 60)] }))
      expectButtons(['Отозвать накладную № 42', RECALL])

      await actor.click(pageButton(RECALL))
      expect(ask().getByText(/В накладной 120 кодов\.$/)).toBeTruthy()
      await actor.click(ask().getByRole('button', { name: 'Отозвать' }))
      await waitFor(() => expect(recall.mock.calls).toEqual([[41, 9]]))
    })

    it('спрашивает подтверждение: сколько кодов вернётся на склад; «Отмена» — запроса нет', async () => {
      clientBills.mockResolvedValue([toClient(41)])
      const actor = await at(waiting())
      await actor.click(pageButton(RECALL))
      expect(ask().getByText('Коды вернутся на склад импортёра, их можно будет передать снова. В накладной 180 кодов.')).toBeTruthy()
      await actor.click(ask().getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(recall).not.toHaveBeenCalled()
      expect(clientBills).toHaveBeenCalledTimes(1)
      expectButtons([RECALL])
    })

    it('подтвердили — recall с id импортёра, на время запроса кнопка занята; оба списка перечитаны с ним же, коды снова можно передать, итог — диктору', async () => {
      let own = waiting(), sent = [toClient(41)]
      importerShipments.mockImplementation(async () => [own])
      clientBills.mockImplementation(async () => sent)
      let answer = () => {}
      recall.mockReturnValue(new Promise((resolve) => { answer = () => resolve(undefined) }))
      const actor = await openAt(`${HIS}&id=25`, admin)
      await actor.click(pageButton(RECALL))
      await actor.click(ask().getByRole('button', { name: 'Отозвать' }))
      expect(recall.mock.calls).toEqual([[41, 9]])
      expect([pageButton(RECALL).disabled, pageButton(RECALL).getAttribute('aria-busy')]).toEqual([true, 'true'])
      expect([importerShipments.mock.calls, clientBills.mock.calls]).toEqual([[[9]], [[9]]])

      own = inWork(25, [part(1, { circulated: 180 })]); sent = []
      await act(async () => answer())
      await waitFor(() => expect(pageStatus()).toBe('Коды вернулись на склад импортёра'))
      expect([importerShipments.mock.calls, clientBills.mock.calls]).toEqual([[[9], [9]], [[9], [9]]])
      expectButtons(['Передать клиенту · 180 кодов'])
      expect(pageButton('Передать клиенту').disabled).toBe(false)
    })

    it('часть строк ещё в обороте (шаг накладной прежний) — итог отзыва диктору тот же', async () => {
      const items = [item(5, 1, 120), item(5, 2, 60)]
      let own = inWork(25, [part(1, { clientWaiting: 120 }), part(2, { circulated: 60 })], { items }), sent = [toClient(41, 'sent', [item(5, 1, 120)])]
      importerShipments.mockImplementation(async () => [own])
      clientBills.mockImplementation(async () => sent)
      recall.mockImplementation(async () => { own = inWork(25, [part(1, { circulated: 120 }), part(2, { circulated: 60 })], { items }); sent = []; return undefined })
      const actor = await openAt(`${HIS}&id=25`, admin)
      expectButtons([RECALL, 'Передать клиенту · 60 кодов'])
      await actor.click(pageButton(RECALL))
      await actor.click(ask().getByRole('button', { name: 'Отозвать' }))
      await waitFor(() => expect(pageStatus()).toBe('Коды вернулись на склад импортёра'))
      expect(recallButtons()).toEqual([])
      expect(pageButton('Передать клиенту').textContent).toContain('180 кодов')
    })

    it('отозвать не вышло (409) — сообщение сервера, оба списка перечитаны, кнопка остаётся и снова доступна, итога нет', async () => {
      clientBills.mockResolvedValue([toClient(41)])
      recall.mockRejectedValue(Object.assign(new Error('Клиент уже принял накладную'), { status: 409 }))
      const actor = await at(waiting())
      await actor.click(pageButton(RECALL))
      await actor.click(ask().getByRole('button', { name: 'Отозвать' }))
      expect(await screen.findByText('Клиент уже принял накладную')).toBeTruthy()
      await waitFor(() => expect(pageButton(RECALL).disabled).toBe(false))
      expect([importerShipments.mock.calls, clientBills.mock.calls]).toEqual([[[9], [9]], [[9], [9]]])
      expect(pageStatus()).toBe('')
    })

    it('накладные клиенту не загрузились — страница без кнопок отзыва и с ошибкой; «Повторить» запрашивает снова', async () => {
      clientBills.mockRejectedValueOnce(new Error('Сеть недоступна')).mockResolvedValue([toClient(41)])
      const actor = await at(waiting())
      expect((await screen.findByRole('alert')).textContent).toContain('Сеть недоступна')
      expect(within(details()).getByRole('heading', { level: 1, name: 'Накладная № 25' })).toBeTruthy()
      expect(recallButtons()).toEqual([])

      await actor.click(screen.getByRole('button', { name: 'Повторить' }))
      await waitFor(() => expect(recallButtons()).toHaveLength(1))
      expect([importerShipments.mock.calls, clientBills.mock.calls]).toEqual([[[9], [9]], [[9], [9]]])
      expect(screen.queryByText('Сеть недоступна')).toBeNull()
    })

    it('у самого импортёра накладные клиенту запрашиваются без id, кнопки отзыва нет', async () => {
      clientBills.mockResolvedValue([toClient(41)])
      importerShipments.mockResolvedValue([waiting()])
      await openAt(`${LIST}?id=25`)
      await act(async () => {})
      expect(clientBills.mock.calls).toEqual([[undefined]])
      expectButtons([])
    })
  })
})

describe('Приёмка клиента', () => {
  const client: User = { id: 5, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }
  const api = vi.mocked(clientShipmentsApi)
  const bill = (id: number, status: ClientShipment['status'], items: ShipmentItem[], extra: Partial<ClientShipment> = {}): ClientShipment => ({
    id, status, note: '', rejectedBySystem: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false, clientId: 5, clientName: 'ИП Сёмин', clientDeleted: false,
    codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id}T20:00:00`, items, ...extra,
  })
  const billList = () => [
    bill(14, 'accepted', [item(3, 1, 60)]), bill(13, 'rejected', [item(4, 1, 64)], { note: REASON, importerName: 'Ли Импорт', importerDeleted: true }), bill(12, 'sent', [item(5, 1, 120), item(5, 2, 60)]),
  ]
  const decided = (extra: Partial<ClientShipment>) => billList().map((one) => one.id === 12 ? { ...one, decidedAt: '2026-12-15T10:00:00', ...extra } : one)
  const openClient = (path = '/marking/acceptance') => openAt(path, client)
  beforeEach(() => { api.shipments.mockResolvedValue(billList()) })

  it('столбец «Импортёр» (удалённый — «(удалён)»), ждущие первыми, поиск по импортёру; чужие накладные не запрашиваются; строка открывает подробности здесь же', async () => {
    const actor = await openClient()
    expect(within(table()).getByRole('columnheader', { name: 'Импортёр' })).toBeTruthy()
    expect(numbers()).toEqual(['12', '14', '13'])
    expect(within(rowOf(13)).getByText('Ли Импорт (удалён)')).toBeTruthy()
    expect(importerShipments).not.toHaveBeenCalled()
    expect(shipmentsApi.shipments).not.toHaveBeenCalled()

    const search = screen.getByRole('searchbox', { name: 'Поиск накладных' }) as HTMLInputElement
    expect(search.placeholder).toBe('Импортёр или номер накладной')
    await actor.type(search, 'ли импорт')
    expect(numbers()).toEqual(['13'])

    // Поиск — в адресе: накладная открывается вместе с ним, «Приёмка» вернёт к найденному.
    const found = new URLSearchParams({ q: 'ли импорт' })
    expect(address()).toBe(`/marking/acceptance?${found}`)
    await actor.click(within(rowOf(13)).getByRole('link'))
    expect(address()).toBe(`/marking/acceptance?id=13&${found}`)
    expect(kind()).toBe('Импортёр · Ли Импорт (удалён)')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись импортёру.`)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe(`/marking/acceptance?${found}`)
  })

  it('поиск и плашка — в адресе: после обновления страницы те же', async () => {
    const actor = await openClient()
    await actor.click(within(table().closest('section') as HTMLElement).getByRole('button', { name: /^Отклонено/ }))
    await actor.type(screen.getByRole('searchbox', { name: 'Поиск накладных' }), 'ли')
    expect(address()).toBe('/marking/acceptance?status=rejected&q=%D0%BB%D0%B8')
    cleanup()

    await openClient(address())
    expect((screen.getByRole('searchbox', { name: 'Поиск накладных' }) as HTMLInputElement).value).toBe('ли')
    expect(screen.getByRole('button', { name: /^Отклонено/ }).getAttribute('aria-pressed')).toBe('true')
    expect(numbers()).toEqual(['13'])
  })

  it('плашки: «Ваш ход» — принять, итоги — по статусу накладной; ?status=accepted — «Принято»; шагов импортёра (?status=circulate) нет — «Все»; этап один — «Принято», кнопок в строках нет', async () => {
    await openClient('/marking/acceptance?status=accepted')
    expect(chips()).toEqual(['Все: 3', 'Примите коды: 1', 'Принято: 1', 'Отклонено: 1'])
    expect(pressed()).toEqual(['Принято: 1'])
    expect(numbers()).toEqual(['14'])
    cleanup()
    await openClient('/marking/acceptance?status=circulate')
    expect(pressed()).toEqual(['Все: 3'])
    expect(within(table()).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['№', 'Импортёр', 'Накладная', 'Кодов', 'Принято', 'Статус', ''])
    expect([12, 14, 13].map((id) => [badge(id), stagesOf(id), note(id)])).toEqual([
      ['Примите коды', ['0 0% — ваш ход'], ''], ['Принято', ['60 100%'], ''], ['Отклонено', ['0 0%'], `Причина: «${REASON}»`],
    ])
    expect(within(table()).queryByRole('button')).toBeNull()
  })

  it('ход накладной клиента — один этап «Принято»: оборот и передача его не касаются; принята — итог плашкой', async () => {
    await openClient('/marking/acceptance?id=12')
    expect([summary(), dates(), strip()]).toEqual(['2 строки · 180 кодов', 'отправлена 12.12, 08:05', ['0 0% — ваш ход']])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'])
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
    act(() => navigate('/marking/acceptance?id=14', { search: true }))
    expect([dates(), strip()]).toEqual(['отправлена 14.12, 08:05 · принята 14.12, 20:00', ['60 100%']])
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
  })

  it('накладных нет — «Передач от импортёра пока нет»', async () => {
    api.shipments.mockResolvedValue([])
    await openClient()
    expect(screen.getByText('Передач от импортёра пока нет')).toBeTruthy()
  })

  it('«Принять» идёт на странице накладной, ушли в список — принято: итог диктору, строка уже «Принято», шагов клиента не осталось', async () => {
    let finish = () => {}
    api.accept.mockReturnValue(new Promise((resolve) => { finish = () => resolve(bill(12, 'accepted', [])) }))
    const actor = await openClient('/marking/acceptance?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(badge(12)).toBe('Примите коды')
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await act(async () => finish())
    await waitFor(() => expect(badge(12)).toBe('Принято'))
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    expect(accept).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('Передача принята')
    expect(within(chipBar()).getByText('Здесь от вас ничего не нужно')).toBeTruthy()
  })

  it('подробности: строки заказа — из накладных клиента; «Принять» — accept с codeCount', async () => {
    api.rows.mockResolvedValue({ fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15271-002', photo: '' }] })
    const actor = await openClient('/marking/acceptance?id=12')
    await screen.findByText('BONAVI')
    expect(cells()).toEqual([['1', 'BONAVI', '15271-002', '120 кодов', 'Примите коды'], ['2', '—', '—', '60 кодов', 'Примите коды']])
    expect(api.rows.mock.calls).toEqual([[12]])
    expect(billRows).not.toHaveBeenCalled()
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await acceptOpen(actor)
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    expect(await accepted()).toBeTruthy()
  })

  it('«Отменить приёмку» — у принятой с undoable: после подтверждения накладная снова ждёт решения', async () => {
    api.shipments.mockResolvedValue(billList().map((one) => one.id === 14 ? { ...one, undoable: true } : one))
    api.undo.mockResolvedValue({} as ClientShipment)
    const actor = await openClient('/marking/acceptance?id=14')
    await actor.click(within(details()).getByRole('button', { name: 'Отменить приёмку' }))
    const box = within(screen.getByRole('dialog', { name: 'Отменить приёмку накладной № 14?' }))
    api.shipments.mockResolvedValue(billList().map((one) => one.id === 14 ? { ...one, status: 'sent', decidedAt: null } : one))
    await actor.click(box.getByRole('button', { name: 'Отменить приёмку' }))
    expect(api.undo.mock.calls).toEqual([[14]])
    expect(await within(details()).findByRole('button', { name: 'Принять · 60 кодов' })).toBeTruthy()
    expect(undo).not.toHaveBeenCalled()
  })

  it('отменить приёмку нельзя (409) — сообщение сервера; undoable нет — кнопки нет', async () => {
    api.shipments.mockResolvedValue(billList().map((one) => one.id === 14 ? { ...one, undoable: true } : one))
    api.undo.mockRejectedValue(Object.assign(new Error('Приёмку уже не отменить'), { status: 409 }))
    const actor = await openClient('/marking/acceptance?id=14')
    api.shipments.mockResolvedValue(billList())
    await actor.click(within(details()).getByRole('button', { name: 'Отменить приёмку' }))
    await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отменить приёмку' }))
    expect(await screen.findByText('Приёмку уже не отменить')).toBeTruthy()
    await waitFor(() => expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull())
  })

  it('«Отклонить» с причиной — reject, коды вернулись импортёру', async () => {
    const actor = await openClient('/marking/acceptance?id=12')
    api.shipments.mockResolvedValue(decided({ status: 'rejected', note: 'Брак' }))
    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const box = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    await actor.type(box.getByRole('textbox', { name: 'Причина' }), 'Брак')
    await actor.click(box.getByRole('button', { name: 'Отклонить' }))
    expect(api.reject.mock.calls).toEqual([[12, 'Брак', 180]])
    expect(await within(details()).findByText('Причина: «Брак». Коды вернулись импортёру.')).toBeTruthy()
    expect(reject).not.toHaveBeenCalled()
  })

  it('«Приехало не всё» — коробки этой накладной, accept с недостачей и причиной; остальное вернулось импортёру', async () => {
    api.boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }, { fileId: 5, sourceRow: 2, boxes: [] }])
    const actor = await openClient('/marking/acceptance?id=12')
    await actor.click(within(details()).getByRole('button', { name: 'Приехало не всё' }))
    const box = within(screen.getByRole('dialog', { name: 'Приехало не всё' }))
    await actor.click(await box.findByRole('checkbox', { name: '15271-002' }))
    api.shipments.mockResolvedValue(decided({ status: 'accepted', items: [item(5, 1, 120, { status: 'accepted', missing: 60, missingBoxes: ['15271-002'], note: 'Не приехала' }), item(5, 2, 60, { status: 'accepted' })] }))
    await actor.click(box.getByRole('button', { name: /^Принять/ }))
    expect(api.boxes).toHaveBeenCalledWith(12)
    expect(boxes).not.toHaveBeenCalled()
    expect(api.accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }], 'Не приехала']])
    expect(await within(details()).findByText('Принятые коды у вас, остальные вернулись импортёру.')).toBeTruthy()
  })

  it('импортёр отозвал накладную (409) — сообщение сервера и «Накладная не найдена»', async () => {
    api.accept.mockRejectedValue(Object.assign(new Error('Импортёр отозвал накладную'), { status: 409 }))
    const actor = await openClient('/marking/acceptance?id=12')
    api.shipments.mockResolvedValue(billList().slice(0, 2))
    await acceptOpen(actor)
    expect(await screen.findByText('Накладная не найдена')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Импортёр отозвал накладную')
  })
})

describe('Накладная логиста', () => {
  const cargo: User = { id: 7, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
  const cargoShipments = vi.mocked(shipmentsApi.shipments)
  // Время — местное (без Z), чтобы часы в ожиданиях не зависели от пояса.
  const bill = (id: number, status: Shipment['status'], clientName: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
    id, status, note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, rejectedBySystem: false,
    codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id}T20:00:00`, items, ...extra,
  })
  const cargoList = (): Shipment[] => [
    bill(15, 'accepted', 'ИП Сёмин', [item(1, 1, 100, { status: 'accepted', missing: 40, note: 'Не приехала' }), item(1, 2, 25, { status: 'rejected', note: 'Брак' })]),
    bill(13, 'rejected', 'ТОО Алтын', [item(4, 1, 64, { status: 'rejected', note: REASON })], { note: REASON }),
    bill(12, 'sent', 'ТОО Алтын', [item(1, 1, 180, { ...boot, status: 'sent' })], { changedAt: '2026-12-13T09:30:00' }),
  ]
  const openCargo = (path: string) => openAt(path, cargo)
  const back = () => screen.getByRole('link', { name: 'Все заказы' }).getAttribute('href')

  beforeEach(() => { cargoShipments.mockResolvedValue(cargoList()) })

  it.each(['', '?status=sent', '?id=abc'])('/marking/acceptance%s без накладной — сразу «Маркировки», без записи в истории и запроса', async (search) => {
    window.history.replaceState(null, '', '/marking/acceptance' + search)
    const length = window.history.length
    await openCargo('/marking/acceptance' + search)
    expect(address()).toBe('/marking')
    expect(window.history.length).toBe(length)
    expect(screen.queryByRole('main')).toBeNull()
    expect(cargoShipments).not.toHaveBeenCalled()
  })

  it('отклонённая: клиент, причина видимым текстом и у строки, без кнопок решения и запроса строк; назад — «Все заказы»', async () => {
    await openCargo('/marking/acceptance?id=13&status=rejected')
    expect(address()).toBe('/marking/acceptance?id=13&status=rejected')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 13')
    expect(kind()).toBe('Клиент · ТОО Алтын')
    expect(within(details()).getByText(`Причина: «${REASON}».`)).toBeTruthy()
    expect(cells()).toEqual([['1', 'Товар 1', '64 кода', 'Отклонено']])
    expect(stage(1)).toEqual(['Отклонено', 'error', `Причина: «${REASON}»`])
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(back()).toBe('/marking')
    for (const api of [billRows, clientShipmentsApi.rows, importerShipments, clientShipmentsApi.shipments]) expect(api).not.toHaveBeenCalled()
  })

  it('ждущая — тоже только просмотр: решают в «Маркировках»', async () => {
    await openCargo('/marking/acceptance?id=12')
    // Принять её — шаг логиста, поэтому этап жёлтый («ваш ход»), хотя кнопка — в «Маркировках».
    expect([dates(), strip()]).toEqual(['отправлена 12.12, 08:05 · изменена 13.12, 09:30', ['0 0% — ваш ход']])
    // Кнопок нет — в шапке итог плашкой; у строк — «Ждёт приёмки», а не шаг «Примите коды»: делают его не здесь.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Ждёт приёмки')
    expect(cells()).toEqual([['1', 'H-2206-1', 'Ботинки', '36-1, 37-2', '180 кодов', 'Ждёт приёмки']])
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('принята не вся: недостача и причина отказа — у строк; пояснения получателя («коды у вас») нет', async () => {
    await openCargo('/marking/acceptance?id=15')
    expect(cells()).toEqual([['1', 'Товар 1', '60 из 100', 'Принято 60 из 100'], ['2', 'Товар 2', '25 кодов', 'Отклонено']])
    expect([stage(1), stage(2)]).toEqual([
      ['Принято 60 из 100', 'warn', 'Приехало не всё: нет 40 кодов. Причина: «Не приехала»'], ['Отклонено', 'error', 'Причина: «Брак»'],
    ])
    expect(within(details()).queryByText(/коды у вас/)).toBeNull()
    expect(strip()).toEqual(['60 48%'])
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('чужой ?id= — «Накладная не найдена», назад — «Все заказы»', async () => {
    await openCargo('/marking/acceptance?id=999')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
    expect(back()).toBe('/marking')
  })

  it('ошибка загрузки — её текст, «Повторить» открывает накладную', async () => {
    cargoShipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await openCargo('/marking/acceptance?id=13')
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    await actor.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Накладная № 13' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
