// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeNumberInput, NumberField } from './NumberField'

afterEach(cleanup)

describe('normalizeNumberInput', () => {
  it('accepts a comma or a dot and drops thousands spaces', () => {
    expect(normalizeNumberInput('66 974,8')).toBe('66974.8')
    expect(normalizeNumberInput('452.59')).toBe('452.59')
    expect(normalizeNumberInput('9 500')).toBe('9500')
  })
})

describe('NumberField', () => {
  const field = () => render(createElement(NumberField, { value: '1000', onChange: () => {} })).container.querySelector('input') as HTMLInputElement

  it('вход по Tab (весь текст выделен) — после смены «1 000» на «1000» текст снова выделен целиком', async () => {
    const input = field()
    input.setSelectionRange(0, input.value.length)
    fireEvent.focus(input)
    await waitFor(() => expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['1000', 0, 4]))
  })

  it('текст при входе не меняется («500») — выделение не трогаем, даже если оно осталось с прошлого входа', () => {
    const input = render(createElement(NumberField, { value: '500', onChange: () => {} })).container.querySelector('input') as HTMLInputElement
    const select = vi.spyOn(input, 'select')
    input.setSelectionRange(0, input.value.length)
    fireEvent.focus(input)
    expect(select).not.toHaveBeenCalled()
  })

  it('щелчок мышью (курсор в тексте) — выделение не появляется', async () => {
    const input = field()
    input.setSelectionRange(2, 2)
    fireEvent.focus(input)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    // Где встанет курсор, решает браузер; важно, что текст не выделен.
    expect(input.value).toBe('1000')
    expect(input.selectionStart).toBe(input.selectionEnd)
  })
})
