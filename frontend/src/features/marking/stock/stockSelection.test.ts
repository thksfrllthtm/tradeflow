import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StockRow } from '../shipmentsApi'
import { stockFiles } from './stockModel'
import { acceptCount, addItems, applyShort, countError, filePick, pickFiles, pickRows, reconcileSelection, requestSign, selectionErrors, selectionSummary, sendItems, stockSelection } from './stockSelection'

const stockRow = (fileId: number, sourceRow: number, stock: number): StockRow =>
  ({ fileId, sourceRow, stock, fileName: `файл ${fileId}.xlsx`, fileCreatedAt: '', name: '', article: '', sizes: '', sent: 0, accepted: 0 })

// Файл 1: две строки с кодами и одна пустая; файл 2: одна строка.
const rows = () => [stockRow(1, 5, 30), stockRow(1, 6, 10), stockRow(1, 7, 0), stockRow(2, 3, 25)]
const [file1, file2] = stockFiles(rows())

beforeEach(() => { stockSelection.reset() })

describe('выбор файла', () => {
  it('файл целиком: каждая строка с остатком — на весь остаток, пустая не выбирается', () => {
    const selection = pickFiles({}, [file1], true)
    expect(selection).toEqual({ '1:5': '30', '1:6': '10' })
    expect(filePick(file1, selection)).toEqual({ state: 'whole', rows: 2, codes: 40 })
    expect(filePick(file2, selection)).toEqual({ state: 'none', rows: 0, codes: 0 })
  })

  it('частично: не все строки или не весь остаток строки', () => {
    expect(filePick(file1, { '1:5': '30' })).toEqual({ state: 'partial', rows: 1, codes: 30 })
    expect(filePick(file1, { '1:5': '12', '1:6': '10' })).toEqual({ state: 'partial', rows: 2, codes: 22 })
    // Неверное количество в поле — строка выбрана, кодов 0.
    expect(filePick(file1, { '1:5': '', '1:6': '10' })).toEqual({ state: 'partial', rows: 2, codes: 10 })
  })

  it('отметить частично выбранный файл — весь файл; снять — все его строки, другие файлы остаются', () => {
    const whole = pickFiles({ '1:5': '3', '2:3': '25' }, [file1], true)
    expect(whole).toEqual({ '1:5': '30', '1:6': '10', '2:3': '25' })
    expect(pickFiles(whole, [file1], false)).toEqual({ '2:3': '25' })
  })

  it('«отметить все» — все файлы группы; повторно — снять', () => {
    const all = pickFiles({}, [file1, file2], true)
    expect(selectionSummary(all)).toEqual({ files: 2, rows: 3, codes: 65 })
    expect(pickFiles(all, [file1, file2], false)).toEqual({})
  })
})

describe('подсчёт выбора', () => {
  it('по нескольким файлам: файлы, строки и коды', () => {
    expect(selectionSummary({ '1:5': '12', '1:6': '10', '2:3': '25', '14:2': '1' })).toEqual({ files: 3, rows: 4, codes: 48 })
    expect(selectionSummary({})).toEqual({ files: 0, rows: 0, codes: 0 })
  })

  it('количество разбирается так же, как при проверке поля: «1 2» — 12 кодов, «2.5» — 0', () => {
    expect(selectionSummary({ '1:5': '1 2', '1:6': '2.5' })).toEqual({ files: 1, rows: 2, codes: 12 })
  })
})

describe('сверка с остатками', () => {
  it('строка исчезла или на складе 0 — убрана; остаток меньше количества — уменьшено до остатка; остальное как было', () => {
    const next = reconcileSelection({ '1:5': '30', '1:6': '4', '1:7': '1', '9:9': '3', '2:3': '' },
      [stockRow(1, 5, 20), stockRow(1, 6, 10), stockRow(1, 7, 0), stockRow(2, 3, 25)])
    expect(next).toEqual({ '1:5': '20', '1:6': '4', '2:3': '' })
  })

  it('ничего не изменилось — тот же объект', () => {
    const selection = { '1:5': '30' }
    expect(reconcileSelection(selection, rows())).toBe(selection)
  })

  it('неверное количество («32.5») — 0 кодов, сверка текст клиента не затирает', () => {
    const selection = { '1:5': '32.5' }
    expect(reconcileSelection(selection, [stockRow(1, 5, 500)])).toBe(selection)
    expect(selectionSummary(selection).codes).toBe(0)
  })
})

describe('«Отправить снова»: строки передачи добавляются к выбору', () => {
  const add = (chosen: string, count: number) => addItems({ '1:1': chosen, '9:9': '3' }, [{ fileId: 1, sourceRow: 1, count }])

  it('уже выбранная строка — большее из выбранного и передачи, не сумма; остальные как были', () => {
    expect(add('26', 4)).toEqual({ '1:1': '26', '9:9': '3' })
    expect(add('2', 5)).toEqual({ '1:1': '5', '9:9': '3' })
  })

  it('выбранное пустое или неверное — количество передачи', () => {
    expect(add('', 5)).toEqual({ '1:1': '5', '9:9': '3' })
    expect(add('abc', 5)).toEqual({ '1:1': '5', '9:9': '3' })
  })

  it('повторный add ничего не меняет — тот же объект', () => {
    const items = [{ fileId: 1, sourceRow: 1, count: 5 }, { fileId: 2, sourceRow: 1, count: 7 }]
    const once = addItems({ '9:9': '3' }, items)
    expect(once).toEqual({ '9:9': '3', '1:1': '5', '2:1': '7' })
    expect(addItems(once, items)).toBe(once)
  })
})

describe('общее хранилище выбора', () => {
  it('отметка, «Отправить снова» добавляет строки к выбору, сверка и сброс; подписчик узнаёт об изменениях', () => {
    const listener = vi.fn()
    const unsubscribe = stockSelection.subscribe(listener)

    stockSelection.pickFiles([file1], true)
    expect(stockSelection.get()).toEqual({ '1:5': '30', '1:6': '10' })

    // Новая строка передачи добавлена; уже выбранная на 10 при передаче 4 — 10; остальные как были.
    stockSelection.add([{ fileId: 2, sourceRow: 3, count: 7 }, { fileId: 1, sourceRow: 6, count: 4 }])
    expect(stockSelection.get()).toEqual({ '1:5': '30', '1:6': '10', '2:3': '7' })
    // Повторное «Отправить снова» и пустой набор ничего не меняют — подписчик не будится.
    const before = listener.mock.calls.length
    stockSelection.add([{ fileId: 2, sourceRow: 3, count: 7 }, { fileId: 1, sourceRow: 6, count: 4 }])
    stockSelection.add([])
    expect(listener).toHaveBeenCalledTimes(before)

    stockSelection.reconcile([stockRow(2, 3, 5)])
    expect(stockSelection.get()).toEqual({ '2:3': '5' })
    const calls = listener.mock.calls.length
    stockSelection.reconcile([stockRow(2, 3, 5)])
    expect(listener).toHaveBeenCalledTimes(calls)

    stockSelection.reset()
    expect(stockSelection.get()).toEqual({})
    expect(listener).toHaveBeenCalledTimes(calls + 1)

    unsubscribe()
    stockSelection.pickFiles([file2], true)
    expect(listener).toHaveBeenCalledTimes(calls + 1)
  })
})

describe('выбор строк', () => {
  it('отметить: весь остаток; уже выбранная сохраняет своё количество; без остатка не отметить; снять — убрать', () => {
    const [a, b, empty] = rows()
    expect(pickRows({}, [a], true)).toEqual({ '1:5': '30' })
    expect(pickRows({ '1:5': '7', '2:3': '' }, [a, b, empty], true)).toEqual({ '1:5': '7', '1:6': '10', '2:3': '' })
    expect(pickRows({ '1:5': '7', '1:6': '10', '2:3': '1' }, [a, b], false)).toEqual({ '2:3': '1' })
  })

  it('ничего не изменилось — тот же объект', () => {
    const selection = { '1:5': '30' }
    expect(pickRows(selection, [rows()[0]], true)).toBe(selection)
    expect(pickRows(selection, [rows()[1]], false)).toBe(selection)
  })

  it('хранилище: количество задаётся только выбранной строке', () => {
    stockSelection.pickRows([rows()[0]], true)
    stockSelection.setCount('1:5', '')
    stockSelection.setCount('1:6', '3')
    expect(stockSelection.get()).toEqual({ '1:5': '' })
  })
})

describe('количество', () => {
  it.each([
    ['', 25, 'Укажите количество'], ['   ', 25, 'Укажите количество'], ['0', 25, 'Минимум 1'], ['00', 25, 'Минимум 1'],
    ['26', 25, 'На складе только 25'], ['1500', 1234, 'На складе только 1 234'], ['1', 25, ''], ['25', 25, ''], ['007', 25, ''], [' 12 ', 25, ''],
    ['1 2', 25, ''], ['1 2', 5, 'На складе только 5'],
    // Не целое — ошибка, а не 325 и не «годится» при большом остатке.
    ['32.5', 500, 'Только целое число'], ['12,5', 500, 'Только целое число'], ['-3', 500, 'Только целое число'], ['20шт', 500, 'Только целое число'],
    [' 2.5 ', 25, 'Только целое число'],
  ])('«%s» при остатке %i — «%s»', (text, stock, error) => {
    expect(countError(text, stock)).toBe(error)
  })

  it.each([
    ['12', '5', '12'], ['', '5', ''], [' 25 ', '5', '25'], ['1 000', '5', '1000'], ['007', '5', '007'],
    ['32.5', '5', '32.5'], ['12,5', '5', '12,5'], ['-3', '5', '-3'], ['20 шт', '5', '20шт'], ['abc', '5', 'abc'],
    ['1234567', '123456', '123456'], ['32.5555', '32.555', '32.555'],
  ])('ввод «%s» поверх «%s» — в поле «%s»', (text, previous, shown) => {
    expect(acceptCount(text, previous)).toBe(shown)
  })
})

describe('позиции передачи', () => {
  it('ошибки и позиции — в порядке строк склада; позиции — только строки с верным количеством', () => {
    const selection = { '2:3': '7', '1:5': '31', '1:6': '10' }
    expect(selectionErrors(selection, rows()).map((row) => `${row.fileId}:${row.sourceRow}`)).toEqual(['1:5'])
    expect(sendItems(selection, rows())).toEqual([{ fileId: 1, sourceRow: 6, count: 10 }, { fileId: 2, sourceRow: 3, count: 7 }])
    expect(sendItems({ '1:5': ' 0012 ' }, rows())).toEqual([{ fileId: 1, sourceRow: 5, count: 12 }])
  })

  it('подпись: карго и позиции без учёта порядка; другое количество, состав или карго — другая подпись', () => {
    const items = [{ fileId: 1, sourceRow: 5, count: 30 }, { fileId: 2, sourceRow: 3, count: 7 }]
    expect(requestSign(7, items)).toBe(requestSign(7, [...items].reverse()))
    expect(new Set([requestSign(7, items), requestSign(8, items), requestSign(7, items.slice(1)), requestSign(7, [{ ...items[0], count: 29 }, items[1]])]).size).toBe(4)
  })

  it('нехватка кодов (409): количество уменьшено до остатка, строка без остатка убрана, остальные как были', () => {
    const { selection, changes } = applyShort({ '1:5': '30', '1:6': '10', '2:3': '7' }, [{ fileId: 1, sourceRow: 5, stock: 12 }, { fileId: 2, sourceRow: 3, stock: 0 }, { fileId: 9, sourceRow: 9, stock: 1 }])
    expect(selection).toEqual({ '1:5': '12', '1:6': '10' })
    expect(changes).toEqual([{ key: '1:5', chosen: 30, stock: 12 }, { key: '2:3', chosen: 7, stock: 0 }])
  })

  it('нехватка не про этот выбор (строки нет в выборе или на складе не меньше выбранного) — изменений нет, выбор тот же', () => {
    const selection = { '1:5': '12', '1:6': '10' }
    const result = applyShort(selection, [{ fileId: 1, sourceRow: 5, stock: 12 }, { fileId: 1, sourceRow: 6, stock: 40 }, { fileId: 2, sourceRow: 3, stock: 0 }])
    expect(result.changes).toEqual([])
    expect(result.selection).toBe(selection)
  })
})

describe('карго и ключ запроса в хранилище', () => {
  it('ключ: та же подпись — тот же ключ, другая — новый; сброс стирает ключ, карго и выбор; «Сбросить» снимает только строки', () => {
    const first = stockSelection.requestKey('7|1:5:30')
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(stockSelection.requestKey('7|1:5:30')).toBe(first)
    const second = stockSelection.requestKey('7|1:5:29')
    expect(second).not.toBe(first)

    stockSelection.setCargo({ id: 7, name: 'Урумчи Логистик' })
    stockSelection.pickRows([rows()[0]], true)
    stockSelection.clear()
    expect([stockSelection.get(), stockSelection.cargo()]).toEqual([{}, { id: 7, name: 'Урумчи Логистик' }])

    stockSelection.pickRows([rows()[0]], true)
    stockSelection.reset()
    expect([stockSelection.get(), stockSelection.cargo()]).toEqual([{}, null])
    expect(stockSelection.requestKey('7|1:5:29')).not.toBe(second)
  })

  it('потерянный ответ: признак ставится на текущий ключ, снимается ответом «нет» на этот ключ и сбросом', () => {
    const key = stockSelection.requestKey('7|1:5:30')
    expect(stockSelection.unconfirmedKey()).toBeNull()
    stockSelection.lose()
    expect(stockSelection.unconfirmedKey()).toBe(key)
    stockSelection.confirm('другой')
    expect(stockSelection.unconfirmedKey()).toBe(key)
    stockSelection.confirm(key)
    expect(stockSelection.unconfirmedKey()).toBeNull()

    stockSelection.lose()
    stockSelection.reset()
    expect(stockSelection.unconfirmedKey()).toBeNull()
  })
})
