import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BillPlace, ImporterStep, SteppedBill, billAt, billMatches, billPath, billPlace, billRows, billStep, billStrip, forActing, handOverText, importerStep, nextStep, progressState, rowSteps, stepAction, stepCodes, stepItems, stepRows } from './importerBill'
import { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { CirculationDetails, HandoverDetails, ImporterOperation, importerStockApi } from './importerStockApi'
import { ShipmentItem } from './shipmentsApi'

vi.mock('./importerStockApi', () => ({ importerStockApi: { circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
const api = vi.mocked(importerStockApi)
beforeEach(() => { vi.resetAllMocks() })

const part = (sourceRow: number, extra: Partial<BillProgress> = {}): BillProgress =>
  ({ fileId: 5, sourceRow, accepted: 0, circulated: 0, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, ...extra })
const back = (extra: Partial<ReturnedCodes> = {}): ReturnedCodes => ({ boxes: null, count: 10, note: 'Брак', bySystem: false, at: '', ...extra })
const bill = (progress?: BillProgress[] | null, status: SteppedBill['status'] = 'accepted'): SteppedBill =>
  ({ id: 30, status, note: '', codeCount: 100, createdAt: '', decidedAt: null, items: [], rejectedBySystem: false, progress })

describe('шаг и статус накладной импортёра', () => {
  // Шаг — по самым отставшим кодам; статус null — обычный, по приёмке.
  it.each<[string, BillProgress[] | null | undefined, ImporterStep | null, string | null]>([
    ['ничего не введено', [part(1, { accepted: 60 }), part(2, { accepted: 40 })], 'circulate', null],
    ['введена часть строки', [part(1, { accepted: 20, circulated: 40 })], 'circulate', null],
    ['введена одна строка из двух', [part(1, { circulated: 60 }), part(2, { accepted: 40 })], 'circulate', null],
    ['часть уже у клиента, остальное не введено', [part(1, { handed: 60 }), part(2, { accepted: 40 })], 'circulate', null],
    ['введено всё', [part(1, { circulated: 60 }), part(2, { circulated: 40 })], 'handover', 'Введено в оборот'],
    ['часть у клиента, остальное введено', [part(1, { handed: 60 }), part(2, { circulated: 40 })], 'handover', 'Введено в оборот'],
    ['часть ждёт клиента, остальное введено', [part(1, { clientWaiting: 60, circulated: 1 })], 'handover', 'Введено в оборот'],
    ['всё ждёт клиента', [part(1, { clientWaiting: 100 })], 'done', 'Ждёт клиента'],
    ['часть ждёт, часть у клиента', [part(1, { clientWaiting: 60 }), part(2, { handed: 40 })], 'done', 'Ждёт клиента'],
    ['всё у клиента', [part(1, { handed: 60 }), part(2, { handed: 40 })], 'done', 'У клиента'],
    ['клиент вернул всё', [part(1, { circulated: 10, returned: back() })], 'handover', 'Вернул клиент'],
    ['клиент вернул часть, остальное у него', [part(1, { circulated: 10, handed: 50, returned: back() }), part(2, { handed: 40 })], 'handover', 'Вернул клиент'],
    ['клиент вернул часть, другая строка не введена', [part(1, { circulated: 10, returned: back() }), part(2, { accepted: 40 })], 'circulate', 'Вернул клиент'],
    ['не приехавшая строка (кодов нет) не мешает', [part(1, { circulated: 60 }), part(2)], 'handover', 'Введено в оборот'],
    ['progress нет (старый сервер)', undefined, null, null],
    ['progress: null', null, null, null],
    ['progress пуст', [], null, null],
    ['во всех строках нули', [part(1)], null, null],
  ])('%s', (_, progress, step, label) => {
    expect(importerStep(bill(progress))).toBe(step)
    expect(progressState(progress ?? [])?.label ?? null).toBe(label)
  })

  it('не принятая — шаг по статусу, что бы ни пришло в progress; ход импортёра — все шаги, кроме конечных', () => {
    expect((['sent', 'rejected'] as const).map((status) => importerStep(bill([part(1, { accepted: 5 })], status)))).toEqual(['sent', 'rejected'])
    expect(([null, 'sent', 'circulate', 'handover', 'done', 'rejected'] as const).map(nextStep)).toEqual([null, 'sent', 'circulate', 'handover', null, null])
  })

  it.each<[string, (ReturnedCodes | null)[], string]>([
    ['одна строка', [back(), null], 'Клиент вернул 10 кодов. Причина: «Брак»'],
    ['одна причина — коды вместе', [back(), back({ count: 5, note: ' Брак ' })], 'Клиент вернул 15 кодов. Причина: «Брак»'],
    ['разные причины — по отдельности', [back(), back({ count: 1, note: 'Не тот цвет' })], 'Клиент вернул 10 кодов. Причина: «Брак» · Клиент вернул 1 код. Причина: «Не тот цвет»'],
    ['коробки — списком', [back({ boxes: ['15271-001'], note: 'Нет' }), back({ boxes: ['15272-004'], note: 'Нет' })], 'Клиент не получил: 15271-001, 15272-004. Причина: «Нет»'],
    ['с коробками и без — не смешиваются', [back({ boxes: ['15271-001'] }), back()], 'Клиент не получил: 15271-001. Причина: «Брак» · Клиент вернул 10 кодов. Причина: «Брак»'],
    ['система', [back({ bySystem: true, note: 'Клиент удалён' })], 'Отклонила система: Клиент удалён'],
  ])('что вернул клиент: %s', (_, returned, tip) => {
    expect(progressState(returned.map((codes, index) => part(index + 1, { circulated: 10, returned: codes })))).toEqual({ status: 'rejected', tone: 'error', label: 'Вернул клиент', tip })
  })
})

describe('stepAction: запрос; кому уйдут коды', () => {
  const rows = [part(1, { accepted: 60, circulated: 5 }), part(2, { circulated: 40 }), part(3, { accepted: 1000 }), part(4, { handed: 7 })]
  // Данные окна «Ввести в оборот»: шаг передаёт их как есть.
  const DETAILS: CirculationDetails = {
    declaration: { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' },
    document: { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345', issuedAt: '2025-07-10' },
    goods: [{ fileId: 5, sourceRow: 1, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' }],
  }
  // Данные окна «Передать клиенту».
  const ACT: HandoverDetails = { sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }

  it('ввод в оборот — все не введённые коды накладной и данные окна; строки без кодов не входят', async () => {
    const { run } = stepAction(bill(rows), 'circulate')
    expect(api.circulate).not.toHaveBeenCalled()
    await run(DETAILS)
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }, { fileId: 5, sourceRow: 3, count: 1000 }], expect.stringMatching(/./), DETAILS, undefined]])
    expect(api.handOver).not.toHaveBeenCalled()
  })

  it('передача — все введённые коды и данные окна; строки без них не входят', async () => {
    await stepAction(bill(rows), 'handover').run(ACT)
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./), ACT, undefined]])
    expect(api.circulate).not.toHaveBeenCalled()
  })

  it('отмеченные строки — шаг только с ними: в запросе — их коды; отмеченная строка без кодов для шага не входит', async () => {
    const keys = new Set(['5:1', '5:2'])
    expect(stepItems(bill(rows), 'circulate', keys)).toEqual([{ fileId: 5, sourceRow: 1, count: 60 }])
    await stepAction(bill(rows), 'circulate', keys).run(DETAILS)
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }], expect.stringMatching(/./), DETAILS, undefined]])

    await stepAction(bill(rows), 'handover', keys).run(ACT)
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./), ACT, undefined]])
  })

  it('сколько кодов затронет шаг и какие шаги возможны: без отметок (и с пустыми) — все строки', () => {
    const keys = new Set(['5:1', '5:2'])
    expect([stepCodes(bill(rows), 'circulate'), stepCodes(bill(rows), 'circulate', keys), stepCodes(bill(rows), 'handover', keys), stepCodes(bill(rows), 'handover', new Set()), stepCodes(bill(null), 'circulate')])
      .toEqual([1060, 60, 45, 45, 0])
    expect([rowSteps(rows), rowSteps([rows[1]]), rowSteps([rows[3]]), rowSteps([])]).toEqual([['circulate', 'handover'], ['handover'], [], []])
  })

  const at = (clientName: string, clientAccepts: boolean, sourceRow = 1) => part(sourceRow, { circulated: 10, clientName, clientAccepts })
  const RECALL = 'Если ошиблись, клиент может отклонить накладную — коды вернутся к вам.'
  const ONCE = 'коды сразу перейдут в «У клиента», отменить это нельзя.'
  const OFF = `Если вход клиента отключён, ${ONCE}`
  const NONE = `Если приёмки нет или вход клиента отключён, ${ONCE}`
  it.each<[string, BillProgress[], string]>([
    ['один клиент', [at('ИП Сёмин', true), at('ИП Сёмин', true, 2)], `Клиент — «ИП Сёмин». ${RECALL} ${OFF}`],
    ['несколько клиентов', [at('ИП Сёмин', true), at('ТОО Алтын', true, 2)], `Клиенты — «ИП Сёмин», «ТОО Алтын»: каждому своя накладная. ${RECALL} ${OFF}`],
    ['клиенту нечем принять', [at('ИП Сёмин', false)], `Клиент — «ИП Сёмин». Приёмки не будет: ${ONCE}`],
    ['один из двух принять не может', [at('ИП Сёмин', true), at('ТОО Алтын', false, 2)],
      `Клиенты — «ИП Сёмин», «ТОО Алтын»: каждому своя накладная. ${RECALL} У «ТОО Алтын» приёмки не будет. ${NONE}`],
    ['один принять не может, у части строк клиента нет', [at('ТОО Алтын', false), at('', false, 2)],
      `Клиент — «ТОО Алтын». У «ТОО Алтын» приёмки не будет. У части строк клиент в заказе не указан, приёмки не будет: ${ONCE}`],
    ['клиент не указан', [at('', false)], `Клиент в заказе не указан, приёмки не будет: ${ONCE}`],
    ['не указан у части строк', [at('ИП Сёмин', true), at('', false, 2)], `Клиент — «ИП Сёмин». ${RECALL} У части строк клиент в заказе не указан, приёмки не будет. ${NONE}`],
    ['клиент строки, которая не уходит, не назван', [at('ИП Сёмин', true), part(2, { accepted: 5, clientName: 'ТОО Алтын' })], `Клиент — «ИП Сёмин». ${RECALL} ${OFF}`],
  ])('кому и что дальше: %s', (_, progress, text) => {
    expect(handOverText(stepRows(bill(progress), 'handover'))).toBe(text)
  })

  it('кому и что дальше: все покупатели выбраны вместо клиентов заказов (sure) — без оговорки про отключённый вход', () => {
    expect(handOverText(stepRows(bill([at('ИП Сёмин', true)]), 'handover'), true)).toBe(`Клиент — «ИП Сёмин». ${RECALL}`)
    expect(handOverText(stepRows(bill([at('ИП Сёмин', true), at('', false, 2)]), 'handover'), true))
      .toBe(`Клиент — «ИП Сёмин». ${RECALL} У части строк клиент в заказе не указан, приёмки не будет. Если приёмки нет, ${ONCE}`)
  })

  it.each<[string, BillProgress[], boolean, string]>([
    ['клиент принимает', [at('ИП Сёмин', true)], false, `Клиент — «ИП Сёмин». Если ошиблись, накладную можно отозвать, пока клиент её не принял. ${OFF}`],
    ['все покупатели выбраны (sure)', [at('ИП Сёмин', true)], true, 'Клиент — «ИП Сёмин». Если ошиблись, накладную можно отозвать, пока клиент её не принял.'],
    ['один из двух принять не может', [at('ИП Сёмин', true), at('ТОО Алтын', false, 2)], false,
      `Клиенты — «ИП Сёмин», «ТОО Алтын»: каждому своя накладная. Если ошиблись, накладную можно отозвать, пока клиент её не принял. У «ТОО Алтын» приёмки не будет. ${NONE}`],
    ['клиенту нечем принять — отзывать нечего', [at('ИП Сёмин', false)], false, `Клиент — «ИП Сёмин». Приёмки не будет: ${ONCE}`],
  ])('администратор за отключённого импортёра (recall): %s', (_, progress, sure, text) => {
    expect(handOverText(stepRows(bill(progress), 'handover'), sure, true)).toBe(text)
  })

  const FOUND: ImporterOperation = { id: 1, kind: 'circulate', codeCount: 60, createdAt: '', items: [] }
  describe.each([['circulate', api.circulate, api.circulateByKey], ['handover', api.handOver, api.handOverByKey]] as const)('ответ потерян: %s', (step, send, byKey) => {
    const fail = (status?: number) => Object.assign(new Error('Сбой'), status ? { status } : {})
    it.each([['нет связи', undefined], ['502', 502]])('%s — нашлось по тому же ключу: успех', async (_, status) => {
      send.mockRejectedValue(fail(status))
      byKey.mockResolvedValue(FOUND)
      await expect(stepAction(bill(rows), step).run()).resolves.toBeUndefined()
      expect(byKey.mock.calls).toEqual([[send.mock.calls[0][2], undefined]])
    })

    it('администратор за отключённого импортёра: его id — и в действии, и в поиске по ключу', async () => {
      send.mockRejectedValue(fail(502))
      byKey.mockResolvedValue(FOUND)
      await stepAction(bill(rows), step, undefined, 9).run()
      expect(send.mock.calls.map((call) => call[4])).toEqual([9])
      expect(byKey.mock.calls).toEqual([[send.mock.calls[0][2], 9]])
    })

    it('не нашлось или проверить не удалось — исходная ошибка; повтор — с новым ключом', async () => {
      send.mockRejectedValue(fail(502))
      byKey.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Другая ошибка'))
      const { run } = stepAction(bill(rows), step)
      await expect(run()).rejects.toThrow('Сбой')
      await expect(run()).rejects.toThrow('Сбой')
      expect(send.mock.calls[1][2]).not.toBe(send.mock.calls[0][2])
    })

    it.each([400, 409])('%s — отказ сервера: по ключу не ищем', async (status) => {
      send.mockRejectedValue(fail(status))
      await expect(stepAction(bill(rows), step).run()).rejects.toMatchObject({ status })
      expect(byKey).not.toHaveBeenCalled()
    })
  })
})

describe('forActing: подпись для администратора за отключённого импортёра', () => {
  it('меняет только целые слова: «как вам», «словами», «у васи» остаются', () => {
    const text = 'Как вам, своими словами, у васи'
    expect(forActing(text, true)).toBe(text)
    expect(forActing('у вас; к вам. Вернули вами', true)).toBe('у импортёра; к импортёру. Вернули импортёром')
  })

  it.each([
    ['Едет к вам', 'Едет к импортёру'], ['У вас, в обороте', 'У импортёра, в обороте'], ['Принятые коды у вас, остальные', 'Принятые коды у импортёра, остальные'],
    ['Принято вами: 2', 'Принято импортёром: 2'], ['У вас и у вас, вами и вами, к вам и к вам', 'У импортёра и у импортёра, импортёром и импортёром, к импортёру и к импортёру'],
    ['Ждёт клиента', 'Ждёт клиента'], ['', ''],
  ])('«%s» → «%s»; без acting — как есть', (text, acting) => {
    expect([forActing(text, true), forActing(text, false)]).toEqual([acting, text])
  })
})

describe('список импортёра «Где товар»', () => {
  // Время — местное (без Z): дни считаются по местному календарю. «Сейчас» — утро 22 декабря 2026.
  const on = (day: number, time = '10:00') => `2026-12-${day}T${time}:00`
  const NOW = new Date(2026, 11, 22, 9)
  // Строка накладной — 50 кодов; без status — решение как у всей накладной.
  const line = (sourceRow: number, extra: Partial<ShipmentItem> = {}): ShipmentItem =>
    ({ fileId: 5, fileName: 'зима.xlsx', sourceRow, name: `Товар ${sourceRow}`, article: `A-${sourceRow}`, sizes: '36-1', count: 50, ...extra })
  // Накладная от 10 декабря, решена 11-го; строк — сколько их в progress (не меньше одной).
  const own = (progress: BillProgress[] | null, extra: Partial<SteppedBill> = {}): SteppedBill => {
    const items = extra.items ?? (progress?.length ? progress : [part(1)]).map((row) => line(row.sourceRow))
    return { ...bill(progress), createdAt: on(10), decidedAt: on(11), items, codeCount: 50 * items.length, ...extra }
  }
  const sent = (day = 22) => own(null, { status: 'sent', createdAt: on(day), decidedAt: null })
  const gone = (sourceRow: number) => line(sourceRow, { status: 'rejected', note: 'Потерялась' })

  describe('billAt и billPlace: коды по местам, группа — по самому отставшему шагу', () => {
    const NONE = { take: 0, circulate: 0, handover: 0, waiting: 0, client: 0 }
    it.each<[string, SteppedBill, Partial<typeof NONE>, BillPlace]>([
      ['ждёт приёмки — все коды накладной', sent(), { take: 50 }, 'take'],
      ['коды во всех местах сразу', own([part(1, { accepted: 1, circulated: 2 }), part(2, { clientWaiting: 3, handed: 4 }), part(3, { accepted: 10, handed: 20 })]), { circulate: 11, handover: 2, waiting: 3, client: 24 }, 'circulate'],
      ['всё введено, часть уже ушла', own([part(1, { circulated: 2, clientWaiting: 3, handed: 4 })]), { handover: 2, waiting: 3, client: 4 }, 'handover'],
      ['часть ждёт клиента, часть у него', own([part(1, { clientWaiting: 3 }), part(2, { handed: 4 })]), { waiting: 3, client: 4 }, 'waiting'],
      ['всё у клиента', own([part(1, { handed: 50 })]), { client: 50 }, 'client'],
      ['принята, где коды — не известно (старый сервер)', own(null), {}, 'client'],
      ['отклонена — кодов нет нигде, что бы ни пришло в progress', own([part(1, { accepted: 50 })], { status: 'rejected' }), {}, 'rejected'],
      ['ждёт приёмки, а в progress что-то есть — только «Едет к вам»', own([part(1, { handed: 7 })], { status: 'sent' }), { take: 50 }, 'take'],
    ])('%s', (_, one, codes, place) => {
      expect(billAt(one)).toEqual({ ...NONE, ...codes })
      expect(billPlace(one)).toBe(place)
    })
  })

  describe('billStep: «На этом шаге»', () => {
    const missing = (codes: number, boxes?: string[]) => line(1, { status: 'accepted', missing: codes, missingBoxes: boxes })
    const accepted = (rows: number) => Array.from({ length: rows }, (_, index) => part(index + 1, { accepted: 50 }))

    // since — с какого дня накладная на этом месте.
    it.each<[string, (since: number) => SteppedBill, string]>([
      ['take', sent, 'ждёт приёмки'],
      ['circulate', (since) => own(accepted(1), { decidedAt: on(since) }), 'принято полностью'],
      ['handover', (since) => own([part(1, { circulated: 50, circulatedSince: on(since) })]), 'ИП Сёмин'],
      ['waiting', (since) => own([part(1, { clientWaiting: 50, waitingSince: on(since) })]), 'ИП Сёмин'],
    ])('%s: дни — по календарю, от трёх — заметно', (_, at, note) => {
      expect([22, 21, 20, 19, 12].map((since) => billStep(at(since), NOW))).toEqual([
        { days: 0, slow: false, note }, { days: 1, slow: false, note }, { days: 2, slow: false, note }, { days: 3, slow: true, note }, { days: 10, slow: true, note },
      ])
    })

    it.each<[string, SteppedBill, string, 'error'?]>([
      ['введена часть строк', own([...accepted(2), part(3, { circulated: 50 }), part(4, { clientWaiting: 50 }), part(5, { handed: 50 })]), 'не в обороте 2 строки из 5'],
      ['введена часть кодов каждой строки', own([part(1, { accepted: 10, circulated: 40 })]), 'принято полностью'],
      ['не приехала коробка', own([part(1, { accepted: 40 })], { items: [missing(10, ['15271-001'])] }), 'не приехала 1 коробка', 'error'],
      ['коды коробок не известны', own([part(1, { accepted: 45 })], { items: [missing(5)] }), 'не приехало 5 кодов', 'error'],
      ['недостача важнее не введённых строк', own([part(1, { accepted: 45 }), part(2, { circulated: 50 })], { items: [missing(5), line(2)] }), 'не приехало 5 кодов', 'error'],
      ['строка не приехала целиком', own(accepted(1), { items: [line(1), gone(2)] }), 'не приехала 1 строка', 'error'],
      ['две строки', own(accepted(1), { items: [line(1), gone(2), gone(3)] }), 'не приехали 2 строки', 'error'],
      ['пять строк', own(accepted(1), { items: [line(1), ...[2, 3, 4, 5, 6].map(gone)] }), 'не приехало 5 строк', 'error'],
      ['строка целиком и коробка', own([part(1, { accepted: 40 })], { items: [missing(10, ['15271-001']), gone(2)] }), 'не приехала 1 строка · не приехала 1 коробка', 'error'],
      ['возврат клиента важнее недостачи', own([part(1, { accepted: 40 }), part(2, { circulated: 50, returned: back() })], { items: [missing(10), line(2), gone(3)] }), 'вернул клиент: 1 строка', 'error'],
    ])('ввод в оборот: %s', (_, one, note, tone) => {
      expect(billPlace(one)).toBe('circulate')
      expect(billStep(one, NOW)).toEqual({ days: 11, slow: true, note, tone })
    })

    it.each<[string, SteppedBill, ReturnType<typeof billStep>]>([
      ['самый ранний ввод; клиенты — без повторов, строки без ожидающих передачи кодов не в счёт',
        own([part(1, { circulated: 5, circulatedSince: on(21) }), part(2, { circulated: 5, circulatedSince: on(20), clientName: 'Ким' }), part(3, { circulated: 5 }), part(4, { handed: 5, circulatedSince: on(12), clientName: 'Ли' })]),
        { days: 2, slow: false, note: 'ИП Сёмин, Ким' }],
      ['клиент не указан, даты нет', own([part(1, { circulated: 5, clientName: '' })]), { days: null, slow: false, note: 'клиент не указан' }],
      ['клиент тот же, что в столбце «Клиент», — имя не повторяется', own([part(1, { circulated: 5, circulatedSince: on(21) })], { clientName: 'ИП Сёмин' }), { days: 1, slow: false, note: 'ждёт передачи' }],
      ['в столбце клиентов больше — имя остаётся', own([part(1, { circulated: 5, circulatedSince: on(21) })], { clientName: 'ИП Сёмин, Ким' }), { days: 1, slow: false, note: 'ИП Сёмин' }],
      ['вернул клиент — с даты возврата, а не ввода', own([part(1, { circulated: 5, circulatedSince: on(12), returned: back({ at: on(21) }) })]), { days: 1, slow: false, note: 'вернул клиент: 1 строка', tone: 'error' }],
      ['вернул одну строку, другая ждёт дольше', own([part(1, { circulated: 5, circulatedSince: on(12), returned: back({ at: on(21) }) }), part(2, { circulated: 5, circulatedSince: on(18) })]),
        { days: 4, slow: true, note: 'вернул клиент: 1 строка', tone: 'error' }],
    ])('передача клиенту: %s', (_, one, step) => {
      expect(billPlace(one)).toBe('handover')
      expect(billStep(one, NOW)).toEqual(step)
    })

    it.each<[string, SteppedBill, ReturnType<typeof billStep>]>([
      ['самая ранняя накладная; кому ушло — recipient, каждое имя один раз',
        own([part(1, { clientWaiting: 5, waitingSince: on(20), recipient: 'Ким, Ли' }), part(2, { clientWaiting: 5, waitingSince: on(18), recipient: 'Ли' }), part(3, { handed: 5, recipient: 'Пак' })]), { days: 4, slow: true, note: 'Ким, Ли' }],
      ['получатель не известен — клиент заказа', own([part(1, { clientWaiting: 5, waitingSince: on(22), recipient: '' })]), { days: 0, slow: false, note: 'ИП Сёмин' }],
      ['не известен никто', own([part(1, { clientWaiting: 5, clientName: '' })]), { days: null, slow: false, note: 'клиент ещё не принял' }],
      ['ушло клиенту из столбца «Клиент» — имя не повторяется', own([part(1, { clientWaiting: 5, waitingSince: on(22), recipient: 'ИП Сёмин' })], { clientName: 'ИП Сёмин' }), { days: 0, slow: false, note: 'клиент ещё не принял' }],
      ['ушло другому — имя остаётся', own([part(1, { clientWaiting: 5, waitingSince: on(22), recipient: 'Ким' })], { clientName: 'ИП Сёмин' }), { days: 0, slow: false, note: 'Ким' }],
    ])('ждёт клиента: %s', (_, one, step) => {
      expect(billPlace(one)).toBe('waiting')
      expect(billStep(one, NOW)).toEqual(step)
    })

    it.each<[string, SteppedBill, string, 'error'?]>([
      ['у клиента — самая поздняя дата', own([part(1, { handed: 5, handedAt: on(18), recipient: 'Ким' }), part(2, { handed: 5, handedAt: on(20), recipient: 'Ким' })]), 'Ким · передано 20.12'],
      ['у клиента, даты нет', own([part(1, { handed: 5 })]), 'ИП Сёмин · передано'],
      ['у клиента, имени и даты нет', own([part(1, { handed: 5, clientName: '' })]), 'передано'],
      ['у клиентов из столбца «Клиент» (порядок другой) — без имён', own([part(1, { handed: 5, handedAt: on(20) }), part(2, { handed: 5, clientName: 'Ким' })], { clientName: 'Ким, ИП Сёмин' }), 'передано 20.12'],
      ['принята, где коды — не известно', own(null), 'принято'],
      ['отклонена — причина без кавычек, как у логиста', own(null, { status: 'rejected', note: ' Брак ' }), 'Брак', 'error'],
      ['отклонила система', own(null, { status: 'rejected', note: 'Импортёр удалён', rejectedBySystem: true }), 'Импортёр удалён', 'error'],
      ['отклонена без причины', own(null, { status: 'rejected', note: ' ' }), 'отклонено', 'error'],
    ])('дней нет: %s', (_, one, note, tone) => {
      expect(billStep(one, NOW)).toEqual({ days: null, slow: false, note, tone })
    })
  })

  describe('billStrip: полоса', () => {
    const at = { circulate: (codes: number) => own([part(1, { accepted: codes })]), handover: (codes: number) => own([part(1, { circulated: codes })]),
      waiting: (since: number) => own([part(1, { clientWaiting: 1, waitingSince: on(since) })]), client: () => own([part(1, { handed: 1 })]) }
    const times = (count: number, one: () => SteppedBill) => Array.from({ length: count }, one)

    it('накладных нет — пять пустых мест, «Отклонено» среди них нет; отклонённые и принятые без progress полосу не меняют', () => {
      const empty = ['take', 'circulate', 'handover', 'waiting', 'client'].map((place) => ({ place, codes: 0, unit: 'кодов', count: 0, sub: 'нет накладных', mine: false, tone: undefined }))
      expect(billStrip([], NOW)).toMatchObject(empty)
      expect(billStrip([own(null, { status: 'rejected' }), own(null)], NOW)).toMatchObject(empty)
      expect(billStrip([], NOW).map((one) => one.title)).toEqual(['Едет к вам', 'У вас, не в обороте', 'У вас, в обороте', 'Ждёт клиента', 'У клиента'])
    })

    it('администратор за отключённого импортёра: места — про импортёра, остальное то же', () => {
      const bills = [sent(), at.circulate(1), at.handover(1), at.waiting(19), at.client()]
      const acting = billStrip(bills, NOW, true)
      expect(acting.map((one) => one.title)).toEqual(['Едет к импортёру', 'У импортёра, не в обороте', 'У импортёра, в обороте', 'Ждёт клиента', 'У клиента'])
      expect(acting.map(({ place, sub }) => [place, sub])).toEqual([
        ['take', '1 накладная ждёт приёмки'], ['circulate', '1 накладная · введите в оборот'], ['handover', '1 накладная · передайте клиенту'],
        ['waiting', '1 накладная · не принята 3 дня'], ['client', '1 накладная передана полностью'],
      ])
    })

    it.each<[number, string[]]>([
      [1, ['1 накладная ждёт приёмки', '1 накладная · введите в оборот', '1 накладная · передайте клиенту', '1 накладная', '1 накладная передана полностью']],
      [2, ['2 накладные ждут приёмки', '2 накладные · введите в оборот', '2 накладные · передайте клиенту', '2 накладные', '2 накладные переданы полностью']],
      [5, ['5 накладных ждут приёмки', '5 накладных · введите в оборот', '5 накладных · передайте клиенту', '5 накладных', '5 накладных переданы полностью']],
    ])('подписи: накладных %s', (count, subs) => {
      const strip = billStrip([...times(count, sent), ...times(count, () => at.circulate(1)), ...times(count, () => at.handover(1)), ...times(count, () => at.waiting(20)), ...times(count, at.client)], NOW)
      expect(strip.map((one) => one.sub)).toEqual(subs)
      expect(strip.map((one) => [one.count, one.mine, one.tone])).toEqual([[count, true, undefined], [count, true, undefined], [count, true, undefined], [count, false, undefined], [count, false, undefined]])
    })

    it('коды — по всем накладным, а число накладных — по группам; группы нет — «в N накладных», не жёлтая', () => {
      // Обе накладные — на шаге «Введите в оборот», но их коды есть и дальше.
      const strip = billStrip([own([part(1, { accepted: 1, circulated: 2, clientWaiting: 3 })]), own([part(1, { accepted: 20, circulated: 1 })])], NOW)
      expect(strip.map(({ codes, unit, count, sub, mine }) => [codes, unit, count, sub, mine])).toEqual([
        [0, 'кодов', 0, 'нет накладных', false], [21, 'код', 2, '2 накладные · введите в оборот', true], [3, 'кода', 0, 'в 2 накладных', false], [3, 'кода', 0, 'в 1 накладной', false], [0, 'кодов', 0, 'нет накладных', false],
      ])
    })

    it.each<[string, SteppedBill[], string, 'warn' | undefined]>([
      ['2 дня — без срока', [at.waiting(20)], '1 накладная', undefined],
      ['3 дня', [at.waiting(19)], '1 накладная · не принята 3 дня', 'warn'],
      ['несколько — по самой долгой', [at.waiting(21), at.waiting(17)], '2 накладные · не приняты 5 дней', 'warn'],
      ['долго ждут коды накладной другой группы — без срока', [own([part(1, { accepted: 1, clientWaiting: 1, waitingSince: on(12) })])], 'в 1 накладной', undefined],
    ])('ждёт клиента: %s', (_, bills, sub, tone) => {
      expect(billStrip(bills, NOW)[3]).toMatchObject({ place: 'waiting', sub, tone, mine: false })
    })
  })

  describe('billRows: строки раскрытой накладной', () => {
    const label = (name: string, count: number, note = '', tone: 'ok' | 'warn' | 'error' = 'ok') => ({ label: name, tone, count, note })
    const taken = on(11)
    it.each<[string, SteppedBill, { codes: number; parts: ReturnType<typeof label>[]; since: string | null }]>([
      ['ждёт приёмки — с даты накладной', sent(20), { codes: 50, parts: [label('Ждёт приёмки', 50, '', 'warn')], since: on(20) }],
      ['не введена — с даты приёмки', own([part(1, { accepted: 50 })]), { codes: 50, parts: [label('У вас, не в обороте', 50)], since: taken }],
      ['своя дата решения строки важнее', own([part(1, { accepted: 50 })], { items: [line(1, { status: 'accepted', decidedAt: on(13) })] }), { codes: 50, parts: [label('У вас, не в обороте', 50)], since: on(13) }],
      ['приехало не всё', own([part(1, { accepted: 45 })], { items: [line(1, { status: 'accepted', missing: 5 })] }), { codes: 45, parts: [label('У вас, не в обороте', 45, 'не приехало 5 кодов')], since: taken }],
      ['во всех местах — по порядку цепочки; дата — первого из них', own([part(1, { accepted: 1, circulated: 2, clientWaiting: 3, handed: 4, recipient: 'Ким', circulatedSince: on(12), waitingSince: on(13), handedAt: on(14) })]),
        { codes: 10, parts: [label('У вас, не в обороте', 1), label('У вас, в обороте', 2, 'ИП Сёмин'), label('Ждёт клиента', 3, 'Ким'), label('У клиента', 4, 'Ким')], since: taken }],
      ['введена, часть у клиента', own([part(1, { circulated: 20, handed: 30, circulatedAt: on(16), circulatedSince: on(12), handedAt: on(14) })]),
        { codes: 50, parts: [label('У вас, в обороте', 20, 'ИП Сёмин'), label('У клиента', 30, 'ИП Сёмин')], since: on(12) }],
      ['ждёт клиента', own([part(1, { clientWaiting: 50, waitingSince: on(13) })]), { codes: 50, parts: [label('Ждёт клиента', 50, 'ИП Сёмин')], since: on(13) }],
      ['у клиента, даты нет', own([part(1, { handed: 50 })]), { codes: 50, parts: [label('У клиента', 50, 'ИП Сёмин')], since: null }],
      ['вернул клиент — с даты возврата', own([part(1, { circulated: 10, handed: 40, circulatedSince: on(12), returned: back({ at: on(15) }) })]),
        { codes: 50, parts: [label('Вернул клиент', 10, 'у вас, в обороте · Брак', 'error'), label('У клиента', 40, 'ИП Сёмин')], since: on(15) }],
      ['вернул без причины', own([part(1, { circulated: 10, returned: back({ note: ' ' }) })]), { codes: 10, parts: [label('Вернул клиент', 10, 'у вас, в обороте', 'error')], since: null }],
      ['отклонена — причина строки', own(null, { status: 'rejected', items: [line(1, { status: 'rejected', note: ' Брак ', decidedAt: on(12) })] }), { codes: 50, parts: [label('Отклонено', 50, 'Брак', 'error')], since: on(12) }],
      ['отклонена вся — причина накладной', own(null, { status: 'rejected', note: 'Не тот рейс' }), { codes: 50, parts: [label('Отклонено', 50, 'Не тот рейс', 'error')], since: taken }],
      ['отклонённая строка принятой накладной — не приехала целиком', own([], { items: [gone(1)] }), { codes: 50, parts: [label('Не приехало', 50, 'Потерялась', 'error')], since: taken }],
      ['принята, где коды — не известно', own(null), { codes: 0, parts: [], since: null }],
    ])('%s', (_, one, expected) => {
      const { codes, parts, since } = billRows(one)[0]
      expect({ codes, parts, since }).toEqual(expected)
    })

    // Причину пишет клиент: в ней «у вас» — его слова, их не меняем.
    it.each<[string, SteppedBill, ReturnType<typeof label>[], ReturnType<typeof label>[]]>([
      ['во всех местах', own([part(1, { accepted: 1, circulated: 2, clientWaiting: 3, handed: 4 })]),
        [label('У импортёра, не в обороте', 1), label('У импортёра, в обороте', 2, 'ИП Сёмин'), label('Ждёт клиента', 3, 'ИП Сёмин'), label('У клиента', 4, 'ИП Сёмин')],
        [label('У вас, не в обороте', 1), label('У вас, в обороте', 2, 'ИП Сёмин'), label('Ждёт клиента', 3, 'ИП Сёмин'), label('У клиента', 4, 'ИП Сёмин')]],
      ['вернул клиент, в причине — «у вас» и «вами»', own([part(1, { circulated: 10, returned: back({ note: 'Брак у вас, вами не проверено' }) })]),
        [label('Вернул клиент', 10, 'у импортёра, в обороте · Брак у вас, вами не проверено', 'error')], [label('Вернул клиент', 10, 'у вас, в обороте · Брак у вас, вами не проверено', 'error')]],
      ['вернул без причины', own([part(1, { circulated: 10, returned: back({ note: '' }) })]),
        [label('Вернул клиент', 10, 'у импортёра, в обороте', 'error')], [label('Вернул клиент', 10, 'у вас, в обороте', 'error')]],
    ])('администратор за отключённого импортёра и сам импортёр: %s', (_, one, acting, own) => {
      expect([billRows(one, true)[0].parts, billRows(one)[0].parts]).toEqual([acting, own])
    })

    it('по порядку позиций накладной; коды — своей строки своего заказа', () => {
      const rows = billRows(own([part(1, { accepted: 1 }), { ...part(1, { handed: 2 }), fileId: 6 }, part(3, { circulated: 3 })], { items: [line(3), line(1, { fileId: 6, article: 'B-1', name: 'Кеды', sizes: '40-2' }), line(1)] }))
      expect(rows.map(({ article, name, sizes, codes, parts }) => [article, name, sizes, codes, parts[0].label])).toEqual([
        ['A-3', 'Товар 3', '36-1', 3, 'У вас, в обороте'], ['B-1', 'Кеды', '40-2', 2, 'У клиента'], ['A-1', 'Товар 1', '36-1', 1, 'У вас, не в обороте'],
      ])
    })
  })

  describe('billPath: путь накладной', () => {
    it('все шаги принятой по порядку: числа — строк; «Ждёт клиента» — самая ранняя дата, остальные — самая поздняя', () => {
      const items = [line(1, { status: 'accepted', decidedAt: on(11) }), line(2, { status: 'accepted', decidedAt: on(12) }), ...[3, 4, 5].map((row) => line(row)), line(6, { status: 'rejected', decidedAt: on(13) })]
      expect(billPath(own([
        part(1, { accepted: 50 }), part(2, { circulated: 50, circulatedAt: on(14), returned: back({ at: on(19) }) }),
        part(3, { clientWaiting: 50, circulatedAt: on(16), waitingSince: on(18) }), part(4, { clientWaiting: 20, handed: 30, circulatedAt: on(15), waitingSince: on(17), handedAt: on(20) }),
        part(5, { handed: 50, circulatedAt: on(14), handedAt: on(21) }),
      ], { items }))).toEqual([
        { label: 'Принято вами: 5', at: on(12) },
        { label: 'Не приехало: 1', at: on(13), tone: 'error' },
        { label: 'Введено в оборот: 4', at: on(16) },
        { label: 'Ждёт клиента: 2', at: on(17) },
        { label: 'Клиент вернул: 1', at: on(19), tone: 'error' },
        { label: 'У клиента: 2', at: on(21) },
      ])
    })

    it.each<[string, SteppedBill, ReturnType<typeof billPath>]>([
      ['ждёт приёмки', own(null, { status: 'sent', decidedAt: null, items: [line(1), line(2)] }), [{ label: 'Ждёт приёмки: 2', at: on(10), tone: 'warn' }]],
      ['приняты все строки — без числа', own(null, { items: [line(1), line(2)] }), [{ label: 'Принято вами', at: on(11) }]],
      ['даты шага нет — null', own([part(1, { circulated: 50 })], { decidedAt: null }), [{ label: 'Принято вами', at: null }, { label: 'Введено в оборот: 1', at: null }]],
      ['отклонена импортёром', own(null, { status: 'rejected', items: [line(1), line(2)] }), [{ label: 'Отклонено вами: 2', at: on(11), tone: 'error' }]],
      ['отклонила система', own(null, { status: 'rejected', rejectedBySystem: true }), [{ label: 'Отклонено: 1', at: on(11), tone: 'error' }]],
      ['отклонила система — признак у строки', own(null, { status: 'rejected', items: [line(1, { status: 'rejected', bySystem: true })] }), [{ label: 'Отклонено: 1', at: on(11), tone: 'error' }]],
    ])('%s', (_, one, steps) => {
      expect(billPath(one)).toEqual(steps)
    })

    it.each<[string, SteppedBill, string[], string[]]>([
      ['принята вся', own([part(1, { circulated: 50 })]), ['Принято импортёром', 'Введено в оборот: 1'], ['Принято вами', 'Введено в оборот: 1']],
      ['принята не вся', own(null, { items: [line(1), gone(2)] }), ['Принято импортёром: 1', 'Не приехало: 1'], ['Принято вами: 1', 'Не приехало: 1']],
      ['отклонена импортёром', own(null, { status: 'rejected', items: [line(1), line(2)] }), ['Отклонено импортёром: 2'], ['Отклонено вами: 2']],
      ['отклонила система', own(null, { status: 'rejected', rejectedBySystem: true }), ['Отклонено: 1'], ['Отклонено: 1']],
    ])('администратор за отключённого импортёра и сам импортёр: %s', (_, one, acting, own) => {
      expect([billPath(one, true), billPath(one)].map((steps) => steps.map((step) => step.label))).toEqual([acting, own])
    })
  })

  it.each<[string, string, boolean]>([
    ['пусто — все', ' ', true], ['отправитель, «е» вместо «ё»', 'семен', true], ['номер со знаком', '№ 30', true], ['номер', '30', true], ['файл', 'ЗИМА', true], ['артикул второй строки', 'b-77', true],
    ['другой номер', '№ 31', false], ['название товара — не ищется', 'Товар', false],
  ])('billMatches: %s', (_, query, found) => {
    expect(billMatches({ ...own(null, { items: [line(1), line(2, { article: 'B-77' })] }), who: 'Семён Карго' }, query)).toBe(found)
  })

  it('billMatches: клиенты накладной ищутся, когда переданы (импортёр); без них — нет', () => {
    const one = { ...own(null), who: 'Семён Карго' }
    expect([billMatches(one, 'алтын', 'ТОО Алтын, Ким'), billMatches(one, ' КИМ ', 'ТОО Алтын, Ким'), billMatches(one, 'семен', 'Ким'), billMatches(one, 'ли', 'Ким'), billMatches(one, 'ким')])
      .toEqual([true, true, true, false, false])
  })
})
