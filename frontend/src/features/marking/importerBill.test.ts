import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImporterStep, SteppedBill, importerStep, nextStep, progressState, rowSteps, stepAction, stepCodes } from './importerBill'
import { BillProgress, ReturnedCodes } from './importerShipmentsApi'
import { ImporterOperation, importerStockApi } from './importerStockApi'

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

describe('stepAction: вопрос и запрос', () => {
  const rows = [part(1, { accepted: 60, circulated: 5 }), part(2, { circulated: 40 }), part(3, { accepted: 1000 }), part(4, { handed: 7 })]

  it('ввод в оборот — все не введённые коды накладной; строки без них не входят', async () => {
    const { question, run } = stepAction(bill(rows), 'circulate')
    expect(question).toEqual({ title: 'Ввести в оборот накладную № 30?', action: 'Ввести в оборот',
      text: '2 строки, 1 060 кодов. Отменить ввод в оборот нельзя, приёмку после него — тоже.' })
    expect(api.circulate).not.toHaveBeenCalled()
    await run()
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }, { fileId: 5, sourceRow: 3, count: 1000 }], expect.stringMatching(/./)]])
    expect(api.handOver).not.toHaveBeenCalled()
  })

  it('передача — все введённые коды; строки без них не входят', async () => {
    const { question, run } = stepAction(bill(rows), 'handover')
    expect(question).toMatchObject({ title: 'Передать клиенту накладную № 30?', action: 'Передать' })
    await run()
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./)]])
    expect(api.circulate).not.toHaveBeenCalled()
  })

  it('отмеченные строки — шаг только с ними: накладная названа в тексте вопроса, в запросе — их коды; отмеченная строка без кодов для шага не входит', async () => {
    const keys = new Set(['5:1', '5:2'])
    const { question, run } = stepAction(bill(rows), 'circulate', keys)
    expect(question).toEqual({ title: 'Ввести в оборот отмеченные строки?', action: 'Ввести в оборот',
      text: 'Накладная № 30: 1 строка, 60 кодов. Отменить ввод в оборот нельзя, приёмку после него — тоже.' })
    await run()
    expect(api.circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 60 }], expect.stringMatching(/./)]])

    expect(stepAction(bill(rows), 'handover', keys).question).toMatchObject({ title: 'Передать клиенту отмеченные строки?', action: 'Передать' })
    await stepAction(bill(rows), 'handover', keys).run()
    expect(api.handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 5 }, { fileId: 5, sourceRow: 2, count: 40 }], expect.stringMatching(/./)]])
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
    ['один клиент', [at('ИП Сёмин', true), at('ИП Сёмин', true, 2)], `2 строки, 20 кодов. Клиент — «ИП Сёмин». ${RECALL} ${OFF}`],
    ['несколько клиентов', [at('ИП Сёмин', true), at('ТОО Алтын', true, 2)], `2 строки, 20 кодов. Клиенты — «ИП Сёмин», «ТОО Алтын»: каждому своя накладная. ${RECALL} ${OFF}`],
    ['клиенту нечем принять', [at('ИП Сёмин', false)], `1 строка, 10 кодов. Клиент — «ИП Сёмин». Приёмки не будет: ${ONCE}`],
    ['один из двух принять не может', [at('ИП Сёмин', true), at('ТОО Алтын', false, 2)],
      `2 строки, 20 кодов. Клиенты — «ИП Сёмин», «ТОО Алтын»: каждому своя накладная. ${RECALL} У «ТОО Алтын» приёмки не будет. ${NONE}`],
    ['один принять не может, у части строк клиента нет', [at('ТОО Алтын', false), at('', false, 2)],
      `2 строки, 20 кодов. Клиент — «ТОО Алтын». У «ТОО Алтын» приёмки не будет. У части строк клиент в заказе не указан, приёмки не будет: ${ONCE}`],
    ['клиент не указан', [at('', false)], `1 строка, 10 кодов. Клиент в заказе не указан, приёмки не будет: ${ONCE}`],
    ['не указан у части строк', [at('ИП Сёмин', true), at('', false, 2)], `2 строки, 20 кодов. Клиент — «ИП Сёмин». ${RECALL} У части строк клиент в заказе не указан, приёмки не будет. ${NONE}`],
    ['клиент строки, которая не уходит, не назван', [at('ИП Сёмин', true), part(2, { accepted: 5, clientName: 'ТОО Алтын' })], `1 строка, 10 кодов. Клиент — «ИП Сёмин». ${RECALL} ${OFF}`],
  ])('кому и что дальше: %s', (_, progress, text) => {
    expect(stepAction(bill(progress), 'handover').question.text).toBe(text)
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
