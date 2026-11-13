import { describe, expect, it } from 'vitest'
import { formatCode } from './codes'

describe('formatCode', () => {
  it('разбивает код 4-2-3-1', () => {
    expect(formatCode('6116102000')).toBe('6116 10 200 0')
  })
  it('разбивает префиксы кода по тем же группам', () => {
    expect(formatCode('84')).toBe('84')
    expect(formatCode('8471')).toBe('8471')
    expect(formatCode('847130')).toBe('8471 30')
    expect(formatCode('84713000')).toBe('8471 30 00')
    expect(formatCode('847130000')).toBe('8471 30 000')
  })
  it('уже разбитый код и пробелы по краям — тот же вид', () => {
    expect(formatCode(' 6116 10 200 0 ')).toBe('6116 10 200 0')
  })
  it('не цифры и слишком длинное — без изменений', () => {
    expect(formatCode('')).toBe('')
    expect(formatCode('8471-30')).toBe('8471-30')
    expect(formatCode('61161020001')).toBe('61161020001')
  })
})
