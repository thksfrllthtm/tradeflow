// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { User } from '@/shared/types/user'
import { MarkingStockFilePage, MarkingStockPage } from './MarkingStockPage'
import { MarkingField, MarkingFile, MarkingRow, markingApi } from './markingApi'
import { Shipment, StockRow, shipmentsApi } from './shipmentsApi'

// Сеть подменена (codesUrl — настоящий); шапка с курсами валют не нужна — заглушка.
vi.mock('./shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shipmentsApi')>()
  return { shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), cargos: vi.fn(), send: vi.fn(), shipments: vi.fn(), accept: vi.fn(), reject: vi.fn() } }
})
vi.mock('./markingApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./markingApi')>()
  return { markingApi: { ...actual.markingApi, file: vi.fn() } }
})
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const client: User = { id: 3, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }

const stock = vi.mocked(shipmentsApi.stock)
const cargos = vi.mocked(shipmentsApi.cargos)
const send = vi.mocked(shipmentsApi.send)
const shipments = vi.mocked(shipmentsApi.shipments)
const orderFile = vi.mocked(markingApi.file)

const stockRow = (extra: Partial<StockRow> & Pick<StockRow, 'fileId' | 'sourceRow' | 'name' | 'stock'>): StockRow =>
  ({ fileName: 'заказ.xlsx', fileCreatedAt: '', article: '', sizes: '', sent: 0, accepted: 0, ...extra })
// Три файла в порядке сервера: «обувь.xlsx» (строка с кодами и пустая), «заказ.xlsx» (две строки с кодами),
// «пустой.xlsx» (всё ушло карго).
const rows = (): StockRow[] => [
  stockRow({ fileId: 2, sourceRow: 3, name: 'Сапоги', article: 'BT-1', fileName: 'обувь.xlsx', fileCreatedAt: '2026-12-12T10:00:00Z', stock: 300 }),
  stockRow({ fileId: 2, sourceRow: 4, name: 'Тапочки', article: 'SL-9', fileName: 'обувь.xlsx', fileCreatedAt: '2026-12-12T10:00:00Z', stock: 0, sent: 50, accepted: 250 }),
  stockRow({ fileId: 1, sourceRow: 5, name: 'Кроссовки', article: 'NB-574', fileCreatedAt: '2026-12-10T10:00:00Z', stock: 500, sent: 200, accepted: 100 }),
  stockRow({ fileId: 1, sourceRow: 7, name: 'Сандалии', article: 'SD-2', fileCreatedAt: '2026-12-10T10:00:00Z', stock: 40 }),
  stockRow({ fileId: 1, sourceRow: 6, name: 'Туфли', article: 'TF-3', fileCreatedAt: '2026-12-10T10:00:00Z', stock: 0, sent: 10 }),
  stockRow({ fileId: 9, sourceRow: 2, name: 'Валенки', fileName: 'пустой.xlsx', stock: 0, accepted: 20 }),
]
const shipment = (id: number, status: Shipment['status'], cargoName: string, note = ''): Shipment => ({
  id, status, note, clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName, codeCount: 100, createdAt: '2026-12-14T10:00:00Z', decidedAt: null,
  items: [{ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 5, name: `Позиция ${id}`, article: '', sizes: '', count: 100 }],
})

// Заказ «заказ.xlsx»: строка 4 без кодов (на складе её нет), строки 5–7 с кодами; «child» — короткий заголовок «Детская».
const fields: MarkingField[] = [
  { key: 'brand', title: 'Торговая марка' }, { key: 'article', title: 'Артикул' }, { key: 'color', title: 'Цвет' }, { key: 'child', title: 'Детская обувь' },
]
const orderRow = (sourceRow: number, values: Record<string, string>): MarkingRow =>
  ({ sourceRow, cells: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { source: value, value, status: 'ok' as const }])) })
const order = (): MarkingFile => ({
  id: 1, fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1', fields, ai: { used: [], error: '' },
  rows: [
    orderRow(4, { brand: 'Ecco', article: 'EC-1', color: 'белый', child: 'нет' }),
    orderRow(5, { brand: 'Nike', article: 'NB-574', color: 'черный', child: 'нет' }),
    orderRow(6, { brand: 'Nike', article: 'TF-3', color: 'красный', child: 'да' }),
    orderRow(7, { brand: '', article: 'SD-2', color: 'синий' }),
  ],
  check: null, hasSource: true, photoKinds: false, rulesApplied: true, sent: true, createdBy: 3, returnedAt: null, clientOrder: true,
  marksOpenedAt: '2026-12-13T10:00:00Z', createdByName: 'ИП Сёмин', createdAt: '2026-12-10T10:00:00Z', importerId: null, importerName: '', free: false,
})

beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(null, '', '/marking/stock')
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue([])
  cargos.mockResolvedValue([{ id: 7, name: 'Карго Алматы' }, { id: 8, name: 'Карго Урумчи' }])
  send.mockResolvedValue(shipment(1, 'sent', 'Карго Алматы'))
  orderFile.mockResolvedValue(order())
})
afterEach(cleanup)

const checkbox = (name: string) => screen.getByRole('checkbox', { name: `Выбрать «${name}»` }) as HTMLInputElement
const sendPicked = () => screen.getByRole('button', { name: 'Отправить выбранное' }) as HTMLButtonElement
const pickCargo = (actor: ReturnType<typeof userEvent.setup>, name: string) => actor.selectOptions(screen.getByRole('combobox', { name: 'Карго' }), name)
const confirm = async (actor: ReturnType<typeof userEvent.setup>, title: string) =>
  actor.click(within(screen.getByRole('dialog', { name: title })).getByRole('button', { name: 'Отправить' }))

describe('MarkingStockPage: список файлов', () => {
  async function openStock() {
    const actor = userEvent.setup()
    render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)
    await screen.findByText('заказ.xlsx')
    return actor
  }

  const filesTable = () => document.querySelectorAll('table')[0] as HTMLTableElement
  const fileNames = () => [...filesTable().querySelectorAll('tbody tr')].map((tr) => tr.querySelector('.mkl-name')?.textContent ?? tr.textContent)
  const fileRow = (name: string) => within(filesTable()).getByRole('link', { name }).closest('tr') as HTMLTableRowElement
  // Подпись полосы «Коды» и её отрезки: класс (без класса — на складе) и длина (flex-grow).
  const codes = (name: string) => fileRow(name).querySelector('td.mkl-stages-col .mkl-stage-now')?.textContent
  const segments = (name: string) => [...fileRow(name).querySelectorAll('.mkl-segs .mkl-seg')]
    .map((seg) => [seg.className.replace('progress mkl-seg', '').trim(), (seg as HTMLElement).style.flexGrow])
  const pickAll = () => screen.getByRole('checkbox', { name: 'Выбрать все показанные файлы' }) as HTMLInputElement
  const hint = () => screen.getByRole('status')

  describe('файлы', () => {
    it('строка на файл в порядке сервера: №, имя ссылкой, «N строк · дата», «Коды» — где коды файла', async () => {
      await openStock()

      expect(within(filesTable()).getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['', '№', 'Файл', 'Коды'])
      expect(fileNames()).toEqual(['обувь.xlsx', 'заказ.xlsx', 'пустой.xlsx'])
      expect([...filesTable().querySelectorAll('tbody td.mkl-num-col')].map((td) => td.textContent)).toEqual(['1', '2', '3'])
      expect(fileRow('заказ.xlsx').querySelector('.mkl-sub')?.textContent).toBe('3 строки · 10.12.2026')
      expect(fileRow('пустой.xlsx').querySelector('.mkl-sub')?.textContent).toBe('1 строка')
      expect(codes('обувь.xlsx')).toBe('300 на складе · 50 ждут приёмки · 250 у карго')
      expect(codes('заказ.xlsx')).toBe('540 на складе · 210 ждут приёмки · 100 у карго')
      expect(codes('пустой.xlsx')).toBe('20 у карго')
      expect(within(filesTable()).getByRole('link', { name: 'заказ.xlsx' }).getAttribute('href')).toBe('/marking/stock/1')
      expect(screen.getByRole('combobox', { name: 'Карго' }).textContent).toBe('Выберите каргоКарго АлматыКарго Урумчи')
      // Строк товаров на списке нет, «Отправить всё» — тоже.
      expect(screen.queryByText('Кроссовки')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Отправить всё' })).toBeNull()
    })

    it('подпись «Коды»: только склад, все три части, нулевые пропущены, всё у карго; числа — отдельным шрифтом, цвет слов — как у отрезков', async () => {
      stock.mockResolvedValue([
        stockRow({ fileId: 1, sourceRow: 1, name: 'А', fileName: 'склад.xlsx', stock: 40 }),
        stockRow({ fileId: 2, sourceRow: 1, name: 'Б', fileName: 'всё.xlsx', stock: 25, sent: 10, accepted: 5 }),
        stockRow({ fileId: 3, sourceRow: 1, name: 'В', fileName: 'без-приёмки.xlsx', stock: 25, accepted: 5 }),
        stockRow({ fileId: 4, sourceRow: 1, name: 'Г', fileName: 'заказ.xlsx', stock: 0, accepted: 40 }),
      ])
      await openStock()

      expect(codes('склад.xlsx')).toBe('40 на складе')
      expect(codes('всё.xlsx')).toBe('25 на складе · 10 ждут приёмки · 5 у карго')
      expect(codes('без-приёмки.xlsx')).toBe('25 на складе · 5 у карго')
      expect(codes('заказ.xlsx')).toBe('40 у карго')
      const caption = fileRow('всё.xlsx').querySelector('.mkl-stage-now') as HTMLElement
      expect([...caption.querySelectorAll('b.mkl-stage-count')].map((b) => b.textContent)).toEqual(['25', '10', '5'])
      expect([...caption.querySelectorAll(':scope > span')].map((span) => span.className)).toEqual(['', 'mks-sent', 'mks-accepted'])
    })

    it('полоса «Коды»: отрезок на каждую ненулевую часть, длина — по числу кодов; для диктора скрыта', async () => {
      stock.mockResolvedValue([
        stockRow({ fileId: 1, sourceRow: 1, name: 'А', fileName: 'склад.xlsx', stock: 40 }),
        stockRow({ fileId: 2, sourceRow: 1, name: 'Б', fileName: 'всё.xlsx', stock: 25, sent: 10, accepted: 5 }),
        stockRow({ fileId: 3, sourceRow: 1, name: 'В', fileName: 'заказ.xlsx', stock: 25, accepted: 5 }),
      ])
      await openStock()

      expect(segments('склад.xlsx')).toEqual([['', '40']])
      expect(segments('всё.xlsx')).toEqual([['', '25'], ['mks-sent', '10'], ['mks-accepted', '5']])
      expect(segments('заказ.xlsx')).toEqual([['', '25'], ['mks-accepted', '5']])
      expect(fileRow('всё.xlsx').querySelector('.mkl-segs')?.getAttribute('aria-hidden')).toBe('true')
    })

    it('щелчок по строке или имени открывает файл склада; по галочке — нет', async () => {
      const actor = await openStock()

      await actor.click(checkbox('обувь.xlsx'))
      expect(window.location.pathname).toBe('/marking/stock')

      await actor.click(fileRow('обувь.xlsx').querySelector('td.mkl-stages-col') as HTMLElement)
      expect(window.location.pathname).toBe('/marking/stock/2')

      window.history.replaceState(null, '', '/marking/stock')
      await actor.click(within(filesTable()).getByRole('link', { name: 'заказ.xlsx' }))
      expect(window.location.pathname).toBe('/marking/stock/1')
    })

    it('подзаголовок страницы — как отправлять коды', async () => {
      await openStock()

      expect(screen.getByText('Полученные коды маркировки — отправляйте карго целыми файлами или откройте файл и выберите строки')).toBeTruthy()
    })

    it('пустой склад — «На складе пока пусто…», без подзаголовка, таблицы файлов и отправки; блок «Передачи» остаётся', async () => {
      stock.mockResolvedValue([])
      render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)

      expect(await screen.findByText('На складе пока пусто. Коды появятся здесь, когда по вашему заказу будут получены маркировки.')).toBeTruthy()
      expect(screen.queryByText(/Полученные коды маркировки/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Отправить выбранное' })).toBeNull()
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(screen.getByRole('heading', { name: 'Передачи' })).toBeTruthy()
      expect(screen.getByText(/^Передач пока нет\./)).toBeTruthy()
    })

    it('ошибка загрузки — сообщение под шапкой, а не «пустой склад»', async () => {
      stock.mockRejectedValue(new Error('сеть недоступна'))
      render(<ConfirmProvider><MarkingStockPage user={client} onLogout={() => undefined} /></ConfirmProvider>)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByText(/На складе пока пусто/)).toBeNull()
    })

    it('поиск по имени файла без учёта регистра; ничего не нашлось — сообщение', async () => {
      const actor = await openStock()
      const search = screen.getByRole('searchbox', { name: 'Поиск по складу' })

      await actor.type(search, 'ОБУВЬ')
      expect(fileNames()).toEqual(['обувь.xlsx'])

      await actor.clear(search)
      await actor.type(search, 'кроссовки')
      expect(fileNames()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
    })
  })

  describe('выбор файлов', () => {
    it('без карго или без отмеченных файлов «Отправить выбранное» неактивна', async () => {
      const actor = await openStock()

      expect(sendPicked().disabled).toBe(true)
      await actor.click(checkbox('заказ.xlsx'))
      expect(sendPicked().disabled).toBe(true)

      await pickCargo(actor, 'Карго Алматы')
      expect(sendPicked().disabled).toBe(false)

      await actor.click(checkbox('заказ.xlsx'))
      expect(sendPicked().disabled).toBe(true)
    })

    it('подсказка у кнопки: без отметок — «Отметьте файлы для отправки» (серая), с отметками — сколько файлов и кодов', async () => {
      const actor = await openStock()
      expect([hint().textContent, hint().className]).toEqual(['Отметьте файлы для отправки', 'mks-picked'])

      await actor.click(checkbox('заказ.xlsx'))
      expect([hint().textContent, hint().className]).toEqual(['Выбрано: 1 файл, 540 кодов', 'mks-picked chosen'])

      await actor.click(checkbox('обувь.xlsx'))
      expect(hint().textContent).toBe('Выбрано: 2 файла, 840 кодов')
      expect([...hint().querySelectorAll('b')].map((b) => b.textContent)).toEqual(['2', '840'])
      expect(hint().closest('.mks-send')).toBe(sendPicked().closest('.mks-send'))

      // Отмечены все файлы с кодами — «выбрать все» снимает.
      await actor.click(pickAll())
      expect(hint().textContent).toBe('Отметьте файлы для отправки')
    })

    it('файл без кодов на складе отметить нельзя', async () => {
      const actor = await openStock()

      expect(checkbox('пустой.xlsx').disabled).toBe(true)
      await actor.click(checkbox('пустой.xlsx'))
      expect(checkbox('пустой.xlsx').checked).toBe(false)
    })

    it('«выбрать все» отмечает показанные файлы с кодами, повторно — снимает; часть отмечена — промежуточное состояние', async () => {
      const actor = await openStock()

      await actor.click(checkbox('обувь.xlsx'))
      expect([pickAll().checked, pickAll().indeterminate]).toEqual([false, true])

      await actor.click(pickAll())
      expect([checkbox('обувь.xlsx').checked, checkbox('заказ.xlsx').checked, checkbox('пустой.xlsx').checked]).toEqual([true, true, false])
      expect([pickAll().checked, pickAll().indeterminate]).toEqual([true, false])

      await actor.click(pickAll())
      expect([checkbox('обувь.xlsx').checked, checkbox('заказ.xlsx').checked]).toEqual([false, false])
    })

    it('«выбрать все» при поиске — только найденные файлы', async () => {
      const actor = await openStock()
      await actor.type(screen.getByRole('searchbox', { name: 'Поиск по складу' }), 'заказ')

      await actor.click(pickAll())
      await actor.clear(screen.getByRole('searchbox', { name: 'Поиск по складу' }))

      expect([checkbox('обувь.xlsx').checked, checkbox('заказ.xlsx').checked]).toEqual([false, true])
    })
  })

  describe('отправка', () => {
    it('отмеченные файлы уходят целиком: все строки с кодами, count = на складе, пустые строки пропущены; подтверждение с числом кодов и файлов', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Урумчи')
      await actor.click(checkbox('обувь.xlsx'))
      await actor.click(checkbox('заказ.xlsx'))

      await actor.click(sendPicked())
      expect(send).not.toHaveBeenCalled()
      await confirm(actor, 'Отправить 840 кодов из 2 файлов карго Карго Урумчи?')

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(8, [{ fileId: 2, sourceRow: 3, count: 300 }, { fileId: 1, sourceRow: 5, count: 500 }, { fileId: 1, sourceRow: 7, count: 40 }])
    })

    it('один файл — «из 1 файла»; «Отмена» — ничего не отправлено, отметка осталась', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('заказ.xlsx'))

      await actor.click(sendPicked())
      await actor.click(within(screen.getByRole('dialog', { name: 'Отправить 540 кодов из 1 файла карго Карго Алматы?' })).getByRole('button', { name: 'Отмена' }))

      expect(send).not.toHaveBeenCalled()
      expect(checkbox('заказ.xlsx').checked).toBe(true)
    })

    it('после успеха склад и передачи перечитаны, отметки сняты', async () => {
      const actor = await openStock()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('обувь.xlsx'))
      stock.mockResolvedValue(rows().map((row) => row.sourceRow === 3 ? { ...row, stock: 0, sent: 300 } : row))
      shipments.mockResolvedValue([shipment(1, 'sent', 'Карго Алматы')])

      await actor.click(sendPicked())
      await confirm(actor, 'Отправить 300 кодов из 1 файла карго Карго Алматы?')

      expect(await screen.findByText('Ждёт приёмки')).toBeTruthy()
      expect(stock).toHaveBeenCalledTimes(2)
      expect(shipments).toHaveBeenCalledTimes(2)
      expect(codes('обувь.xlsx')).toBe('350 ждут приёмки · 250 у карго')
      expect([checkbox('обувь.xlsx').checked, checkbox('обувь.xlsx').disabled]).toEqual([false, true])
      expect(sendPicked().disabled).toBe(true)
      expect(screen.queryByRole('alert')).toBeNull()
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

    it('передач нет — строка-пояснение вместо таблицы передач', async () => {
      await openStock()

      expect(screen.getByText('Передач пока нет. Здесь будет видно, что вы отправили и что карго принял или отклонил.').className).toBe('loading-text')
      expect(document.querySelectorAll('table')).toHaveLength(1)
      expect(screen.queryByRole('columnheader', { name: 'Состав' })).toBeNull()
    })

    it('передачи есть — таблица передач, без строки-пояснения', async () => {
      shipments.mockResolvedValue([shipment(1, 'sent', 'Карго Алматы')])
      await openStock()

      expect(await screen.findByRole('columnheader', { name: 'Состав' })).toBeTruthy()
      expect(document.querySelectorAll('table')).toHaveLength(2)
      expect(screen.queryByText(/Передач пока нет/)).toBeNull()
    })
  })
})

describe('MarkingStockFilePage: файл склада', () => {
  async function openFile(fileId = 1) {
    const actor = userEvent.setup()
    render(<ConfirmProvider><MarkingStockFilePage user={client} fileId={fileId} onLogout={() => undefined} /></ConfirmProvider>)
    await screen.findByRole('table', { name: 'Строки файла' })
    return actor
  }

  const table = () => screen.getByRole('table', { name: 'Строки файла' })
  const count = (name: string) => screen.getByRole('spinbutton', { name: `Сколько кодов «${name}» отправить` }) as HTMLInputElement
  const rowOf = (name: string) => checkbox(name).closest('tr') as HTMLTableRowElement
  const cells = (name: string) => [...rowOf(name).querySelectorAll('td')].map((td) => td.textContent)
  const pickAll = () => screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }) as HTMLInputElement
  const shownRows = () => [...table().querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td.mk-row-no')?.textContent ?? tr.textContent)

  describe('таблица', () => {
    it('заголовок — имя файла и стрелка на склад; столбцы — №, счётчики, «Отправить», затем столбцы заказа в его порядке, без «Статуса» и «Маркировки»', async () => {
      await openFile()

      expect(screen.getByRole('heading', { name: 'заказ.xlsx' })).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('href')).toBe('/marking/stock')
      const heads = within(table()).getAllByRole('columnheader').map((head) => head.textContent)
      expect(heads).toEqual(['№', 'На складе', 'Отправлено', 'У карго', 'Отправить', 'Торговая марка', 'Артикул', 'Цвет', 'Детская'])
      expect(heads).not.toContain('Статус')
      expect(heads).not.toContain('Маркировка')
      expect(table().querySelector('th.mk-article')?.textContent).toBe('Артикул')
    })

    it('только строки с кодами на складе, в порядке заказа, № — номер строки в заказе; значения ячеек заказа, пустое — пусто', async () => {
      await openFile()

      expect(shownRows()).toEqual(['2', '3', '4'])
      expect(cells('Кроссовки')).toEqual(['2', '500', '200', '100', '', 'Nike', 'NB-574', 'черный', 'нет'])
      expect(cells('Туфли')).toEqual(['3', '0', '10', '0', '', 'Nike', 'TF-3', 'красный', 'да'])
      expect(cells('Сандалии')).toEqual(['4', '40', '0', '0', '', '', 'SD-2', 'синий', ''])
      // Строки 4 заказа на складе нет, строки других файлов не показаны.
      expect(screen.queryByText('EC-1')).toBeNull()
      expect(screen.queryByRole('checkbox', { name: 'Выбрать «Сапоги»' })).toBeNull()
      expect(stock).toHaveBeenCalledTimes(1)
      expect(orderFile).toHaveBeenCalledWith(1)
    })

    it('ни редакторов ячеек, ни фильтров столбцов — в строке только галочка и поле количества', async () => {
      await openFile()

      expect(within(table()).queryAllByRole('button')).toEqual([])
      expect(rowOf('Кроссовки').querySelectorAll('input')).toHaveLength(2)
    })

    it('поиск по наименованию и артикулу', async () => {
      const actor = await openFile()
      const search = screen.getByRole('searchbox', { name: 'Поиск по файлу' })

      await actor.type(search, 'САНД')
      expect(shownRows()).toEqual(['4'])

      await actor.clear(search)
      await actor.type(search, 'nb-5')
      expect(shownRows()).toEqual(['2'])

      await actor.clear(search)
      await actor.type(search, 'валенки')
      expect(shownRows()).toEqual(['Ничего не найдено. Измените поиск или фильтр.'])
    })

    it('файл не найден (404) — сообщение и ссылка назад на склад', async () => {
      orderFile.mockRejectedValue(Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 }))
      render(<ConfirmProvider><MarkingStockFilePage user={client} fileId={5} onLogout={() => undefined} /></ConfirmProvider>)

      expect(await screen.findByText(/Файл не найден: его удалили или ссылка неверная/)).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Вернуться на склад' }).getAttribute('href')).toBe('/marking/stock')
      expect(screen.queryByRole('table')).toBeNull()
    })

    it('у файла нет кодов на складе — сообщение и ссылка назад на склад', async () => {
      stock.mockResolvedValue(rows().filter((row) => row.fileId !== 1))
      render(<ConfirmProvider><MarkingStockFilePage user={client} fileId={1} onLogout={() => undefined} /></ConfirmProvider>)

      expect(await screen.findByText(/В этом файле нет маркировок на складе/)).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Вернуться на склад' })).toBeTruthy()
      expect(screen.queryByRole('table')).toBeNull()
    })

    it('другая ошибка загрузки — сообщение под шапкой', async () => {
      orderFile.mockRejectedValue(new Error('сеть недоступна'))
      render(<ConfirmProvider><MarkingStockFilePage user={client} fileId={1} onLogout={() => undefined} /></ConfirmProvider>)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByRole('table')).toBeNull()
    })
  })

  describe('выбор строк', () => {
    it('галочка ставит количество равным остатку и открывает поле; снятая — поле пустое и закрыто', async () => {
      const actor = await openFile()
      expect([count('Кроссовки').value, count('Кроссовки').disabled]).toEqual(['', true])

      await actor.click(checkbox('Кроссовки'))
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value, count('Кроссовки').disabled]).toEqual([true, '500', false])

      await actor.click(checkbox('Кроссовки'))
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value, count('Кроссовки').disabled]).toEqual([false, '', true])
    })

    it('без карго «Отправить выбранное» неактивна, даже с выбранной строкой; карго без строк — тоже', async () => {
      const actor = await openFile()
      await actor.click(checkbox('Кроссовки'))
      expect(sendPicked().disabled).toBe(true)

      await pickCargo(actor, 'Карго Алматы')
      expect(sendPicked().disabled).toBe(false)

      await actor.click(checkbox('Кроссовки'))
      expect(sendPicked().disabled).toBe(true)
    })

    it.each(['0', '501', '', '2.5', '-1'])('количество «%s» вне 1..остаток — поле помечено, «Отправить выбранное» неактивна', async (value) => {
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      fireEvent.change(count('Кроссовки'), { target: { value } })

      expect(count('Кроссовки').getAttribute('aria-invalid')).toBe('true')
      expect(sendPicked().disabled).toBe(true)
    })

    it('количество в пределах (1 и весь остаток) — годится', async () => {
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      for (const value of ['1', '500']) {
        fireEvent.change(count('Кроссовки'), { target: { value } })
        expect(count('Кроссовки').getAttribute('aria-invalid')).toBeNull()
        expect(sendPicked().disabled).toBe(false)
      }
    })

    it('подсказка у кнопки: без отметок — «Отметьте строки…», с отметками — сколько строк и кодов, неверное количество — «Проверьте количество»', async () => {
      const actor = await openFile()
      const hint = () => screen.getByRole('status')
      expect([hint().textContent, hint().className]).toEqual(['Отметьте строки для отправки', 'mks-picked'])

      await actor.click(checkbox('Сандалии'))
      expect(hint().textContent).toBe('Выбрано: 1 строка, 40 кодов')

      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '12' } })
      expect([hint().textContent, hint().className]).toEqual(['Выбрано: 2 строки, 52 кода', 'mks-picked chosen'])
      expect([...hint().querySelectorAll('b')].map((b) => b.textContent)).toEqual(['2', '52'])

      fireEvent.change(count('Кроссовки'), { target: { value: '501' } })
      expect([hint().textContent, hint().className]).toEqual(['Проверьте количество', 'mks-picked error'])

      await actor.click(checkbox('Кроссовки'))
      await actor.click(checkbox('Сандалии'))
      expect(hint().textContent).toBe('Отметьте строки для отправки')
    })

    it('строку с остатком 0 выбрать нельзя', async () => {
      const actor = await openFile()

      expect(checkbox('Туфли').disabled).toBe(true)
      await actor.click(checkbox('Туфли'))
      expect([checkbox('Туфли').checked, count('Туфли').disabled]).toEqual([false, true])
    })

    it('«выбрать все показанные» — строки с кодами из найденных (введённое количество сохраняется), повторно — снимает', async () => {
      const actor = await openFile()
      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '7' } })
      expect(pickAll().indeterminate).toBe(true)

      await actor.click(pickAll())
      expect([count('Кроссовки').value, count('Сандалии').value, checkbox('Туфли').checked, pickAll().checked]).toEqual(['7', '40', false, true])

      await actor.click(pickAll())
      expect([checkbox('Кроссовки').checked, checkbox('Сандалии').checked]).toEqual([false, false])

      await actor.type(screen.getByRole('searchbox', { name: 'Поиск по файлу' }), 'сандал')
      await actor.click(pickAll())
      await actor.clear(screen.getByRole('searchbox', { name: 'Поиск по файлу' }))
      expect([checkbox('Кроссовки').checked, checkbox('Сандалии').checked]).toEqual([false, true])
    })

    it('без наименования подписи галочки и количества — по артикулу, без артикула — «строка N»', async () => {
      const file = order()
      file.rows.push(orderRow(8, { article: '' }))
      orderFile.mockResolvedValue(file)
      stock.mockResolvedValue([...rows(), stockRow({ fileId: 1, sourceRow: 4, name: '', article: 'EC-1', stock: 10 }), stockRow({ fileId: 1, sourceRow: 8, name: '', stock: 10 })])
      await openFile()

      expect([checkbox('EC-1'), count('EC-1'), checkbox('строка 8'), count('строка 8')].every(Boolean)).toBe(true)
    })
  })

  describe('отправка', () => {
    it('«Отправить выбранное» → подтверждение с числом кодов, строк и карго → выбранные строки с введённым количеством', async () => {
      const actor = await openFile()
      await pickCargo(actor, 'Карго Урумчи')
      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '301' } })
      await actor.click(checkbox('Сандалии'))

      await actor.click(sendPicked())
      expect(send).not.toHaveBeenCalled()
      await confirm(actor, 'Отправить 341 код из 2 строк карго Карго Урумчи?')

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(8, [{ fileId: 1, sourceRow: 5, count: 301 }, { fileId: 1, sourceRow: 7, count: 40 }])
    })

    it('выбор переживает поиск — подтверждение называет и скрытые строки: «из 1 строки»', async () => {
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      await actor.type(screen.getByRole('searchbox', { name: 'Поиск по файлу' }), 'сандал')

      await actor.click(sendPicked())
      await confirm(actor, 'Отправить 500 кодов из 1 строки карго Карго Алматы?')

      expect(send).toHaveBeenCalledWith(7, [{ fileId: 1, sourceRow: 5, count: 500 }])
    })

    it('после успеха склад перечитан (заказ — нет), выбор сброшен', async () => {
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      fireEvent.change(count('Кроссовки'), { target: { value: '300' } })
      stock.mockResolvedValue(rows().map((row) => row.sourceRow === 5 ? { ...row, stock: 200, sent: 500 } : row))

      await actor.click(sendPicked())
      await confirm(actor, 'Отправить 300 кодов из 1 строки карго Карго Алматы?')

      await waitFor(() => expect(cells('Кроссовки').slice(1, 4)).toEqual(['200', '500', '100']))
      expect(stock).toHaveBeenCalledTimes(2)
      expect(orderFile).toHaveBeenCalledTimes(1)
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([false, ''])
      expect(sendPicked().disabled).toBe(true)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('409 — сообщение сервера, склад перечитан, выбор сброшен', async () => {
      send.mockRejectedValue(Object.assign(new Error('На складе меньше кодов, чем вы отправляете'), { status: 409 }))
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))
      stock.mockResolvedValue(rows().map((row) => row.sourceRow === 5 ? { ...row, stock: 100 } : row))

      await actor.click(sendPicked())
      await confirm(actor, 'Отправить 500 кодов из 1 строки карго Карго Алматы?')

      expect((await screen.findByRole('alert')).textContent).toContain('На складе меньше кодов, чем вы отправляете')
      expect(stock).toHaveBeenCalledTimes(2)
      expect(cells('Кроссовки')[1]).toBe('100')
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([false, ''])
    })

    it('400 — сообщение сервера, выбор остался', async () => {
      send.mockRejectedValue(Object.assign(new Error('Неверное количество'), { status: 400 }))
      const actor = await openFile()
      await pickCargo(actor, 'Карго Алматы')
      await actor.click(checkbox('Кроссовки'))

      await actor.click(sendPicked())
      await confirm(actor, 'Отправить 500 кодов из 1 строки карго Карго Алматы?')

      expect((await screen.findByRole('alert')).textContent).toContain('Неверное количество')
      expect([checkbox('Кроссовки').checked, count('Кроссовки').value]).toEqual([true, '500'])
    })
  })
})
