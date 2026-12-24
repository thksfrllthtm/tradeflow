// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkingPath, PathItem } from './MarkingPath'

afterEach(cleanup)

// Кружок остановки по подсказке («Название» или «Название · подпись»).
const stepOf = (root: ParentNode, tip: string) => root.querySelector<HTMLElement>(`.mk-path-step[data-tip="${tip}"]`)!
const dotOf = (root: ParentNode, title: string) => stepOf(root, title).querySelector('.mk-path-dot')!
const now = (root: ParentNode) => root.querySelector('.mk-path-now')!
const linesDone = (root: ParentNode) => [...root.querySelectorAll('.mk-path-line')].map((line) => line.classList.contains('done'))

// По умолчанию: «Вопросы» пройдены, «Проверка» — текущая (обе с onClick), «На модерацию» — впереди, без onClick.
function setup(extra: { stops?: PathItem[]; disabled?: boolean } = {}) {
  const onAsks = vi.fn(), onCheck = vi.fn()
  const stops: PathItem[] = [
    { title: 'Вопросы', stop: 'done', onClick: onAsks },
    { title: 'Проверка', stop: 'current', onClick: onCheck },
    { title: 'На модерацию', stop: 'ahead' },
  ]
  const view = render(<MarkingPath stops={stops} doneText="Подготовка пройдена" {...extra} />)
  return { onAsks, onCheck, ...view }
}

describe('MarkingPath: остановки', () => {
  it('с onClick — кнопка с aria-label, без onClick — не кнопка, то же имя скрытым текстом; у обеих подсказка — название', async () => {
    const { onAsks, onCheck } = setup()
    const nav = screen.getByRole('navigation', { name: 'Путь файла' })
    expect(within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Вопросы — пройдено', 'Проверка — текущий шаг'])
    expect(stepOf(nav, 'Вопросы').querySelector('.sr-only')).toBeNull()

    const last = stepOf(nav, 'На модерацию')
    expect(last.tagName).toBe('SPAN')
    expect(last.hasAttribute('aria-label')).toBe(false)
    expect(last.querySelector('.sr-only')!.textContent).toBe('На модерацию — впереди')
    expect([...nav.querySelectorAll('.mk-path-step')].map((step) => step.className)).toEqual(['mk-path-step done', 'mk-path-step current', 'mk-path-step ahead'])

    await userEvent.click(screen.getByRole('button', { name: 'Вопросы — пройдено' }))
    expect(onAsks).toHaveBeenCalledTimes(1)
    expect(onCheck).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка — текущий шаг' }))
    expect(onCheck).toHaveBeenCalledTimes(1)
  })

  it('подпись note входит в имя и подсказку — и у кнопки, и у не кнопки', () => {
    const { container } = setup({ stops: [
      { title: 'Проверка', stop: 'current', note: '3 замечания', onClick: () => undefined },
      { title: 'Отправка логистике', stop: 'ahead', note: '0 из 4 строк' },
    ] })
    expect(screen.getByRole('button', { name: 'Проверка, 3 замечания — текущий шаг' }).getAttribute('data-tip')).toBe('Проверка · 3 замечания')
    expect(stepOf(container, 'Отправка логистике · 0 из 4 строк').querySelector('.sr-only')!.textContent).toBe('Отправка логистике, 0 из 4 строк — впереди')
  })

  it('пройденная остановка — галочка, остальные — номер; линия зелёная только после пройденной', () => {
    const { container } = setup()
    expect(dotOf(container, 'Вопросы').querySelector('svg')).toBeTruthy()
    expect(dotOf(container, 'Вопросы').textContent).toBe('')
    expect(dotOf(container, 'Проверка').querySelector('svg')).toBeNull()
    expect(dotOf(container, 'Проверка').textContent).toBe('2')
    expect(dotOf(container, 'На модерацию').textContent).toBe('3')
    expect(linesDone(container)).toEqual([true, false])
  })
})

describe('MarkingPath: подпись после кружков', () => {
  it('текущая остановка: «шаг N из M», с note — note; от читалки скрыта (повторяет имя остановки)', () => {
    const { container } = setup()
    expect(now(container).textContent).toBe('Проверка · шаг 2 из 3')
    expect(now(container).querySelector('b')!.textContent).toBe('Проверка')
    expect(now(container).getAttribute('aria-hidden')).toBe('true')
    expect(now(container).classList.contains('done')).toBe(false)
    cleanup()

    const noted = setup({ stops: [{ title: 'Вопросы', stop: 'done' }, { title: 'Проверка', stop: 'current', note: '3 замечания' }] })
    expect(now(noted.container).textContent).toBe('Проверка · 3 замечания')
  })

  it('текущей нет — первая непройденная', () => {
    const { container } = setup({ stops: [{ title: 'Вопросы', stop: 'done' }, { title: 'Проверка', stop: 'ahead' }, { title: 'На модерацию', stop: 'ahead' }] })
    expect(now(container).textContent).toBe('Проверка · шаг 2 из 3')
  })

  it('текущая важнее непройденной перед ней', () => {
    const { container } = setup({ stops: [{ title: 'Наименование', stop: 'ahead' }, { title: 'По правилу', stop: 'current' }] })
    expect(now(container).textContent).toBe('По правилу · шаг 2 из 2')
  })

  it('всё пройдено — doneText и класс done, все кружки с галочкой, все линии зелёные', () => {
    const { container } = setup({ stops: [{ title: 'Вопросы', stop: 'done' }, { title: 'Проверка', stop: 'done' }, { title: 'На модерацию', stop: 'done', note: 'не видно' }] })
    expect(now(container).textContent).toBe('Подготовка пройдена')
    expect(now(container).classList.contains('done')).toBe(true)
    expect(container.querySelectorAll('.mk-path-dot svg')).toHaveLength(3)
    expect(linesDone(container)).toEqual([true, true])
  })
})

describe('MarkingPath: недоступен', () => {
  it('disabled — остановки не нажимаются; без него — доступны', async () => {
    const { onAsks, onCheck } = setup({ disabled: true })
    const buttons = screen.getAllByRole('button') as HTMLButtonElement[]
    expect(buttons.map((button) => button.disabled)).toEqual([true, true])
    for (const button of buttons) await userEvent.click(button)
    expect(onAsks).not.toHaveBeenCalled()
    expect(onCheck).not.toHaveBeenCalled()
    cleanup()

    setup()
    expect((screen.getAllByRole('button') as HTMLButtonElement[]).map((button) => button.disabled)).toEqual([false, false])
  })
})
