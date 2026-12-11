// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BudgetNotice } from './BudgetTool'

const text = 'Проверка ИИ исправила цены (1): Товар 51,92 → 14,83'
const dialog = () => screen.queryByRole('dialog', { name: 'Сообщение подбора цен' })

afterEach(cleanup)

describe('BudgetNotice: сообщение подбора — значок у кассы', () => {
  it('пустое сообщение — значка нет', () => {
    const { container } = render(<BudgetNotice text="" />)
    expect(container.innerHTML).toBe('')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('с сообщением — кнопка со скрытым текстом, окошко само не открывается', () => {
    const { container } = render(<BudgetNotice text={text} />)
    const button = screen.getByRole('button', { name: text })
    expect(button.classList.contains('budget-notice')).toBe(true)
    expect(button.textContent).toBe(text)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(dialog()).toBeNull()
    expect(document.querySelector('.budget-notice-text')).toBeNull()
    // Строкой в разметке рядом сообщение не выводится — только внутри кнопки.
    expect(container.querySelectorAll('p')).toHaveLength(0)
  })

  it('нажатие открывает окошко с текстом, повторное — закрывает', () => {
    render(<BudgetNotice text={text} />)
    const button = screen.getByRole('button', { name: text })

    fireEvent.click(button)
    expect(dialog()?.querySelector('.budget-notice-text')?.textContent).toBe(text)
    expect(button.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(button)
    expect(dialog()).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('Esc закрывает окошко', () => {
    render(<BudgetNotice text={text} />)
    fireEvent.click(screen.getByRole('button', { name: text }))
    expect(dialog()).not.toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()
  })
})
