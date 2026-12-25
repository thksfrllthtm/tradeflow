import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImporterStep, SteppedBill, handOverText, importerStep, nextStep, progressState, rowSteps, stepAction, stepCodes, stepItems, stepRows } from './importerBill'
import { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { CirculationDetails, HandoverDetails, ImporterOperation, importerStockApi } from './importerStockApi'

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
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }, { fileId: 5, sourceRow: 3, count: 1000 }], expect.stringMatching(/./), DETAILS]])
    expect(api.handOver).not.toHaveBeenCalled()
  })

  it('передача — все введённые коды и данные окна; строки без них не входят', async () => {
    await stepAction(bill(rows), 'handover').run(ACT)
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./), ACT]])
    expect(api.circulate).not.toHaveBeenCalled()
  })

  it('отмеченные строки — шаг только с ними: в запросе — их коды; отмеченная строка без кодов для шага не входит', async () => {
    const keys = new Set(['5:1', '5:2'])
    expect(stepItems(bill(rows), 'circulate', keys)).toEqual([{ fileId: 5, sourceRow: 1, count: 60 }])
    await stepAction(bill(rows), 'circulate', keys).run(DETAILS)
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }], expect.stringMatching(/./), DETAILS]])

    await stepAction(bill(rows), 'handover', keys).run(ACT)
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./), ACT]])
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

  const FOUND: ImporterOperation = { id: 1, kind: 'circulate', codeCount: 60, createdAt: '', items: [] }
  describe.each([['circulate', api.circulate, api.circulateByKey], ['handover', api.handOver, api.handOverByKey]] as const)('ответ потерян: %s', (step, send, byKey) => {
    const fail = (status?: number) => Object.assign(new Error('Сбой'), status ? { status } : {})
    it.each([['нет связи', undefined], ['502', 502]])('%s — нашлось по тому же ключу: успех', async (_, status) => {
      send.mockRejectedValue(fail(status))
      byKey.mockResolvedValue(FOUND)
      await expect(stepAction(bill(rows), step).run()).resolves.toBeUndefined()
      expect(byKey.mock.calls).toEqual([[send.mock.calls[0][2]]])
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
