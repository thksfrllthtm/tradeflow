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
    asks: 'done' as PathStop, check: 'current' as PathStop, stops: [{ title: 'На модерацию', stop: 'ahead' as PathStop }],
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
    const { container } = setup({ asks: 'done', check: 'done', stops: [{ title: 'На модерацию', stop: 'done' }] })
    expect(screen.getByRole('button', { name: 'Проверка — пройдено' })).toBeTruthy()
    const siteStop = stopOf(container, 'На модерацию')
    expect(siteStop.querySelector('.sr-only')!.textContent).toBe(' — пройдено')
    expect(siteStop.classList.contains('done')).toBe(true)
    expect(siteStop.querySelector('.mk-path-dot svg')).toBeTruthy()
    const lines = container.querySelectorAll('.mk-path-line')
    expect([...lines].every(l => l.classList.contains('done'))).toBe(true)
  })

  it('«Вопросы» — текущий шаг: номер 1, линия не пройдена', () => {
    const { container } = setup({ asks: 'current', check: 'ahead', stops: [{ title: 'На модерацию', stop: 'ahead' }] })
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

  it('checkNote — внутри плашки «Проверка» под подписью, не между остановками; в имя кнопки не входит', () => {
    const { container } = setup({ checkNote: 'замечаний нет' })
    const note = screen.getByText('замечаний нет')
    expect(note.closest('.mk-path-stop')).toBe(stopOf(container, 'Проверка'))
    expect(note.parentElement!.classList.contains('mk-path-text')).toBe(true)
    expect(note.previousElementSibling!.textContent).toBe('Проверка')
    expect(note.getAttribute('data-tip')).toBe('замечаний нет')
    // Непосредственные дети пути — только остановки и линии.
    expect([...container.querySelector('.mk-path')!.children].every((el) => el.matches('.mk-path-stop, .mk-path-line'))).toBe(true)
    expect(screen.getByRole('button', { name: 'Проверка — текущий шаг' })).toBeTruthy()
  })

  it('пустой checkNote не выводится; решений в пути нет', () => {
    const { container } = setup({ checkNote: '' })
    expect(screen.queryByRole('group')).toBeNull()
    expect(container.querySelector('.mk-path-note')).toBeNull()
  })
})

describe('MarkingPath: остановки сотрудника', () => {
  const staff = (name: PathStop, rule: PathStop, check: PathStop = 'done') =>
    setup({ check, stops: [{ title: 'Наименование', stop: name }, { title: 'По правилу', stop: rule }] })

  it('«Наименование» и «По правилу» — номера 3 и 4, не кнопки, состояние скрытым текстом', () => {
    const { container } = staff('current', 'ahead')
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    expect(within(nav).getAllByRole('button')).toHaveLength(2)
    expect(stopOf(container, 'На модерацию')).toBeUndefined()
    const name = stopOf(container, 'Наименование')
    const rule = stopOf(container, 'По правилу')
    expect([name.tagName, rule.tagName]).toEqual(['SPAN', 'SPAN'])
    expect(name.textContent).toBe('3Наименование — текущий шаг')
    expect(rule.textContent).toBe('4По правилу — впереди')
    expect(name.classList.contains('current')).toBe(true)
    expect(rule.classList.contains('ahead')).toBe(true)
    // Порядок: Вопросы, Проверка, Наименование, По правилу.
    expect([...container.querySelectorAll('.mk-path-label')].map((el) => el.textContent)).toEqual(['Вопросы', 'Проверка', 'Наименование', 'По правилу'])
  })

  it('линия перед остановкой зелёная, когда предыдущая пройдена', () => {
    const lines = (c: HTMLElement) => [...c.querySelectorAll('.mk-path-line')].map((l) => l.classList.contains('done'))
    // Вопросы ✓, Проверка ✓, Наименование — текущий: линия к «По правилу» не пройдена.
    expect(lines(staff('current', 'ahead').container)).toEqual([true, true, false])
    cleanup()
    // Наименование ✓: линия к «По правилу» пройдена; у «Наименования» галочка вместо номера.
    const { container } = staff('done', 'current')
    expect(lines(container)).toEqual([true, true, true])
    expect(stopOf(container, 'Наименование').querySelector('.mk-path-dot svg')).toBeTruthy()
    expect(stopOf(container, 'По правилу').querySelector('.mk-path-dot')!.textContent).toBe('4')
    cleanup()
    // Проверка не пройдена — линия к «Наименованию» серая.
    expect(lines(staff('ahead', 'ahead', 'current').container)).toEqual([true, false, false])
  })
})

describe('MarkingPath: подпись третьей остановки', () => {
  it('у всех «На модерацию», остановки «На сайт» нет', () => {
    const { container } = setup()
    expect(stopOf(container, 'На модерацию').textContent).toBe('3На модерацию — впереди')
    expect(stopOf(container, 'На сайт')).toBeUndefined()
  })
})
