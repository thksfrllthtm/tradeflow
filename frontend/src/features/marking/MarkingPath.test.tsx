// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkingPath, PathStop } from './MarkingPath'

afterEach(cleanup)

// Остановка по подписи (у «На модерацию» нет aria-label: подпись + скрытое состояние .sr-only).
const stopOf = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLElement>('.mk-path-stop')].find((el) => el.querySelector('.mk-path-label')?.textContent === label)!

function setup(extra: Partial<Parameters<typeof MarkingPath>[0]> = {}) {
  const props = {
    asks: 'done' as PathStop, check: 'current' as PathStop, site: 'ahead' as PathStop,
    checkNote: '',
    onAsks: vi.fn(), onCheck: vi.fn(), ...extra,
  }
  const view = render(<MarkingPath {...props} />)
  return { ...props, ...view }
}

describe('MarkingPath: остановки', () => {
  it('три остановки с состоянием; «Вопросы» и «Проверка» — кнопки с aria-label, «На модерацию» — не кнопка, состояние скрытым текстом', async () => {
    const { onAsks, onCheck } = setup()
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    expect(within(nav).getByRole('button', { name: 'Вопросы — пройдено' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: 'Проверка — текущий шаг' })).toBeTruthy()
    expect(within(nav).queryByRole('button', { name: /На модерацию/ })).toBeNull()
    const siteStop = stopOf(nav, 'На модерацию')
    expect(siteStop.tagName).toBe('SPAN')
    expect(siteStop.hasAttribute('aria-label')).toBe(false)
    expect(siteStop.classList.contains('ahead')).toBe(true)
    expect(siteStop.querySelector('.sr-only')!.textContent).toBe(' — впереди')
    expect(siteStop.textContent).toBe('3На модерацию — впереди')
    expect(within(nav).getAllByRole('button')).toHaveLength(2)

    await userEvent.click(screen.getByRole('button', { name: 'Вопросы — пройдено' }))
    expect(onAsks).toHaveBeenCalledTimes(1)
    expect(onCheck).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка — текущий шаг' }))
    expect(onCheck).toHaveBeenCalledTimes(1)
  })

  it('пройденная остановка — галочка, остальные — номер; линия после пройденной помечена', () => {
    const { container } = setup()
    const dot = (label: string) => stopOf(container, label).querySelector('.mk-path-dot')!
    expect(dot('Вопросы').querySelector('svg')).toBeTruthy()
    expect(dot('Вопросы').textContent).toBe('')
    expect(dot('Проверка').querySelector('svg')).toBeNull()
    expect(dot('Проверка').textContent).toBe('2')
    expect(dot('На модерацию').textContent).toBe('3')

    const lines = container.querySelectorAll('.mk-path-line')
    expect(lines).toHaveLength(2)
    expect(lines[0].classList.contains('done')).toBe(true)
    expect(lines[1].classList.contains('done')).toBe(false)
  })

  it('всё пройдено — обе линии пройдены, у «На модерацию» галочка', () => {
    const { container } = setup({ asks: 'done', check: 'done', site: 'done' })
    expect(screen.getByRole('button', { name: 'Проверка — пройдено' })).toBeTruthy()
    const siteStop = stopOf(container, 'На модерацию')
    expect(siteStop.querySelector('.sr-only')!.textContent).toBe(' — пройдено')
    expect(siteStop.classList.contains('done')).toBe(true)
    expect(siteStop.querySelector('.mk-path-dot svg')).toBeTruthy()
    const lines = container.querySelectorAll('.mk-path-line')
    expect([...lines].every(l => l.classList.contains('done'))).toBe(true)
  })

  it('«Вопросы» — текущий шаг: номер 1, линия не пройдена', () => {
    const { container } = setup({ asks: 'current', check: 'ahead', site: 'ahead' })
    expect(screen.getByRole('button', { name: 'Вопросы — текущий шаг' }).querySelector('.mk-path-dot')!.textContent).toBe('1')
    expect(screen.getByRole('button', { name: 'Проверка — впереди' })).toBeTruthy()
    expect(container.querySelectorAll('.mk-path-line.done')).toHaveLength(0)
  })
})

describe('MarkingPath: недоступен', () => {
  it('disabled — остановки не нажимаются', async () => {
    const { onAsks, onCheck } = setup({ disabled: true })
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    const buttons = within(nav).getAllByRole('button') as HTMLButtonElement[]
    expect(buttons).toHaveLength(2)
    expect(buttons.every((b) => b.disabled)).toBe(true)
    for (const b of buttons) await userEvent.click(b)
    expect(onAsks).not.toHaveBeenCalled()
    expect(onCheck).not.toHaveBeenCalled()
  })

  it('без disabled — кнопки доступны', () => {
    setup()
    const buttons = within(screen.getByRole('navigation', { name: 'Путь файла' })).getAllByRole('button') as HTMLButtonElement[]
    expect(buttons).toHaveLength(2)
    expect(buttons.some((b) => b.disabled)).toBe(false)
  })
})

describe('MarkingPath: подпись', () => {
  it('checkNote выводится', () => {
    setup({ checkNote: '3 замечания' })
    expect(screen.getByText('3 замечания')).toBeTruthy()
  })

  it('пустой checkNote не выводится; решений в пути нет', () => {
    const { container } = setup({ checkNote: '' })
    expect(screen.queryByRole('group')).toBeNull()
    expect(container.querySelector('.mk-path-note')).toBeNull()
  })
})

describe('MarkingPath: подпись третьей остановки', () => {
  it('у всех «На модерацию», остановки «На сайт» нет', () => {
    const { container } = setup()
    expect(stopOf(container, 'На модерацию').textContent).toBe('3На модерацию — впереди')
    expect(stopOf(container, 'На сайт')).toBeUndefined()
  })
})
