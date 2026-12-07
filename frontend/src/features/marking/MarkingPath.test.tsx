// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkingPath, PathItem, PathStop } from './MarkingPath'

afterEach(cleanup)

const site = (key: string, tip = `сайт ${key}`, current = false): PathItem => ({ key, kind: 'site', tip, current })
const rule = (key: string, tip = `правило ${key}`, current = false): PathItem => ({ key, kind: 'rule', tip, current })

// Остановка по подписи (у «На сайт» нет aria-label: подпись + скрытое состояние .sr-only).
const stopOf = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLElement>('.mk-path-stop')].find((el) => el.querySelector('.mk-path-label')?.textContent === label)!

function setup(extra: Partial<Parameters<typeof MarkingPath>[0]> = {}) {
  const props = {
    asks: 'done' as PathStop, check: 'current' as PathStop, site: 'ahead' as PathStop,
    checkNote: '', solved: 0, items: [] as PathItem[], note: '',
    onAsks: vi.fn(), onCheck: vi.fn(), onItem: vi.fn(), ...extra,
  }
  const view = render(<MarkingPath {...props} />)
  return { ...props, ...view }
}

describe('MarkingPath: остановки', () => {
  it('три остановки с состоянием; «Вопросы» и «Проверка» — кнопки с aria-label, «На сайт» — не кнопка, состояние скрытым текстом', async () => {
    const { onAsks, onCheck } = setup()
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    expect(within(nav).getByRole('button', { name: 'Вопросы — пройдено' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: 'Проверка — текущий шаг' })).toBeTruthy()
    expect(within(nav).queryByRole('button', { name: /На сайт/ })).toBeNull()
    const siteStop = stopOf(nav, 'На сайт')
    expect(siteStop.tagName).toBe('SPAN')
    expect(siteStop.hasAttribute('aria-label')).toBe(false)
    expect(siteStop.classList.contains('ahead')).toBe(true)
    expect(siteStop.querySelector('.sr-only')!.textContent).toBe(' — впереди')
    expect(siteStop.textContent).toBe('3На сайт — впереди')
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
    expect(dot('На сайт').textContent).toBe('3')

    const lines = container.querySelectorAll('.mk-path-line')
    expect(lines).toHaveLength(2)
    expect(lines[0].classList.contains('done')).toBe(true)
    expect(lines[1].classList.contains('done')).toBe(false)
  })

  it('всё пройдено — обе линии пройдены, у «На сайт» галочка', () => {
    const { container } = setup({ asks: 'done', check: 'done', site: 'done' })
    expect(screen.getByRole('button', { name: 'Проверка — пройдено' })).toBeTruthy()
    const siteStop = stopOf(container, 'На сайт')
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
  it('disabled — остановки и прямоугольники не нажимаются', async () => {
    const { onAsks, onCheck, onItem } = setup({ disabled: true, solved: 1, items: [site('s1'), rule('r1')] })
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    const buttons = within(nav).getAllByRole('button') as HTMLButtonElement[]
    expect(buttons).toHaveLength(4)
    expect(buttons.every((b) => b.disabled)).toBe(true)
    for (const b of buttons) await userEvent.click(b)
    expect(onAsks).not.toHaveBeenCalled()
    expect(onCheck).not.toHaveBeenCalled()
    expect(onItem).not.toHaveBeenCalled()
  })

  it('без disabled — кнопки доступны', () => {
    setup({ items: [site('s1')] })
    const buttons = within(screen.getByRole('navigation', { name: 'Путь файла' })).getAllByRole('button') as HTMLButtonElement[]
    expect(buttons).toHaveLength(3)
    expect(buttons.some((b) => b.disabled)).toBe(false)
  })
})

describe('MarkingPath: решения', () => {
  it('нерешённые — кнопки в порядке «сайт» → «правило», решённые не нажимаются', async () => {
    // Вперемешку на входе: на выходе сначала все site, потом rule.
    const items = [rule('r1', 'Материал: «иск. кожа»'), site('s1', 'Пол: пусто', true), rule('r2'), site('s2')]
    const { onItem } = setup({ solved: 3, items })
    const group = screen.getByRole('group', { name: 'Решения: 3 из 7 решено' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['Пол: пусто', 'сайт s2', 'Материал: «иск. кожа»', 'правило r2'])
    expect(buttons.map(b => b.getAttribute('data-tip'))).toEqual(['Пол: пусто', 'сайт s2', 'Материал: «иск. кожа»', 'правило r2'])
    expect(group.querySelectorAll('.mk-path-box')).toHaveLength(7)
    expect(group.querySelectorAll('.mk-path-solved')).toHaveLength(3)
    expect(group.querySelectorAll('button.mk-path-solved')).toHaveLength(0)

    // Классы вида различаются.
    expect(buttons[0].classList.contains('mk-path-site')).toBe(true)
    expect(buttons[0].classList.contains('mk-path-rule')).toBe(false)
    expect(buttons[2].classList.contains('mk-path-rule')).toBe(true)
    expect(buttons[2].classList.contains('mk-path-site')).toBe(false)

    // Текущее — aria-current="true", остальные без него.
    expect(buttons[0].getAttribute('aria-current')).toBe('true')
    expect(buttons.slice(1).every(b => !b.hasAttribute('aria-current'))).toBe(true)

    await userEvent.click(buttons[2])
    expect(onItem).toHaveBeenCalledWith('r1')
    await userEvent.click(buttons[1])
    expect(onItem).toHaveBeenLastCalledWith('s2')
    expect(onItem).toHaveBeenCalledTimes(2)
  })

  it('больше 30 — полоса прогресса вместо прямоугольников', () => {
    const items = Array.from({ length: 11 }, (_, i) => site(`s${i}`))
    setup({ solved: 20, items })
    const group = screen.getByRole('group', { name: 'Решения: 20 из 31 решено' })
    const bar = within(group).getByRole('progressbar', { name: 'Решено' })
    expect(bar.getAttribute('aria-valuenow')).toBe('20')
    expect(bar.getAttribute('aria-valuemax')).toBe('31')
    expect(within(group).queryAllByRole('button')).toHaveLength(0)
    expect(group.querySelectorAll('.mk-path-box')).toHaveLength(0)
  })

  it('ровно 30 — ещё прямоугольники', () => {
    const items = Array.from({ length: 10 }, (_, i) => rule(`r${i}`))
    setup({ solved: 20, items })
    const group = screen.getByRole('group', { name: 'Решения: 20 из 30 решено' })
    expect(within(group).queryByRole('progressbar')).toBeNull()
    expect(within(group).getAllByRole('button')).toHaveLength(10)
    expect(group.querySelectorAll('.mk-path-box')).toHaveLength(30)
  })

  it('всё решено — группа есть, кнопок решений нет', () => {
    setup({ solved: 2, items: [] })
    const group = screen.getByRole('group', { name: 'Решения: 2 из 2 решено' })
    expect(within(group).queryAllByRole('button')).toHaveLength(0)
    expect(group.querySelectorAll('.mk-path-solved')).toHaveLength(2)
  })

  it('решений нет вовсе — группы нет', () => {
    setup({ solved: 0, items: [] })
    expect(screen.queryByRole('group')).toBeNull()
  })
})

describe('MarkingPath: подписи', () => {
  it('note и checkNote выводятся', () => {
    setup({ note: 'осталось 2 вопроса', checkNote: '3 замечания' })
    expect(screen.getByText('осталось 2 вопроса')).toBeTruthy()
    expect(screen.getByText('3 замечания')).toBeTruthy()
  })

  it('пустые note и checkNote не выводятся', () => {
    const { container } = setup({ note: '', checkNote: '' })
    expect(container.querySelector('.mk-path-note')).toBeNull()
  })
})
