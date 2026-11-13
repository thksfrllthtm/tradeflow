import { describe, expect, it } from 'vitest'
import { excludeThrough, namedColumns } from './sheetHeader'

const parsed = {
  sheets: [], images: [], headers: ['A', 'B', 'C'],
  rows: [
    { sourceRow: 1, values: { A: 'Инвойс 357-72', B: '', C: '' }, included: true },
    { sourceRow: 3, values: { A: 'Наименование', B: '', C: 'Наименование' }, included: true },
    { sourceRow: 4, values: { A: 'Перчатки', B: '5', C: 'x' }, included: true },
  ],
}

describe('namedColumns', () => {
  it('берёт названия из строки заголовков: пустые — буквой, повторы — с номером', () => {
    const { names, rows } = namedColumns(parsed, 3)
    expect(names).toEqual(['Наименование', 'B', 'Наименование (2)'])
    expect(rows).toEqual([{ sourceRow: 4, values: { Наименование: 'Перчатки', B: '5', 'Наименование (2)': 'x' }, included: true }])
  })
})

describe('excludeThrough', () => {
  it('снимает флажки со строки заголовков и шапки над ней', () => {
    expect(excludeThrough(parsed, 3).rows.map((row) => row.included)).toEqual([false, false, true])
  })
})
