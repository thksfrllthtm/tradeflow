// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SnowToggle } from './SnowToggle'

// Сезон всегда включён — кнопка видна при любой дате.
vi.mock('./season', () => ({ xmasOn: true }))

afterEach(() => {
  cleanup()
  document.documentElement.classList.remove('xmas-no-snow')
  localStorage.clear()
})

describe('SnowToggle', () => {
  it('выключает и снова включает снег: класс на <html> и выбор в localStorage', () => {
    render(<SnowToggle />)
    const button = screen.getByRole('button', { name: 'Выключить снег' })
    expect(button.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.getAttribute('aria-label')).toBe('Включить снег')
    expect(document.documentElement.classList.contains('xmas-no-snow')).toBe(true)
    expect(localStorage.getItem('xmas.snow')).toBe('0')

    fireEvent.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(document.documentElement.classList.contains('xmas-no-snow')).toBe(false)
    expect(localStorage.getItem('xmas.snow')).toBe('1')
  })

  it('снег уже выключен при загрузке — кнопка предлагает включить', () => {
    document.documentElement.classList.add('xmas-no-snow')
    render(<SnowToggle />)
    expect(screen.getByRole('button', { name: 'Включить снег' }).getAttribute('aria-pressed')).toBe('false')
  })
})
