import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StockRow } from '../shipmentsApi'
import { stockFiles } from './stockModel'
import { filePick, pickFiles, reconcileSelection, selectionSummary, stockSelection } from './stockSelection'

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
})

describe('общее хранилище выбора', () => {
  it('отметка, «Отправить снова» заменяет прежний выбор, сверка и сброс; подписчик узнаёт об изменениях', () => {
    const listener = vi.fn()
    const unsubscribe = stockSelection.subscribe(listener)

    stockSelection.pickFiles([file1], true)
    expect(stockSelection.get()).toEqual({ '1:5': '30', '1:6': '10' })

    stockSelection.replace([{ fileId: 2, sourceRow: 3, count: 7 }])
    expect(stockSelection.get()).toEqual({ '2:3': '7' })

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
