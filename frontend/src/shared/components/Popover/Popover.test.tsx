// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Popover } from './Popover'

// В jsdom нет раскладки: размеры якоря, шапки, поповера и окна подменяем.
const rect = (top: number, bottom: number) =>
  ({ top, bottom, left: 100, right: 300, width: 200, height: bottom - top, x: 100, y: top, toJSON: () => ({}) }) as DOMRect

function header(bottom: number) {
  const element = document.createElement('header')
  element.className = 'app-header'
  element.getBoundingClientRect = () => rect(0, bottom)
  document.body.append(element)
}

// Якорь с заданными границами; parent — предок-слой (или body).
function anchorAt(top: number, bottom: number, parent: HTMLElement = document.body) {
  const element = document.createElement('button')
  element.getBoundingClientRect = () => rect(top, bottom)
  parent.append(element)
  return { current: element }
}

function open(anchor: { current: HTMLElement }, height: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height)
  render(<Popover anchor={anchor} open onClose={() => undefined} role="dialog" label="Окошко" width={320}>содержимое</Popover>)
  const pop = screen.getByRole('dialog', { name: 'Окошко' })
  return { top: pop.style.top, max: pop.style.getPropertyValue('--popover-max'), layered: pop.classList.contains('layered') }
}

beforeEach(() => {
  vi.stubGlobal('innerHeight', 912)
  vi.stubGlobal('innerWidth', 1280)
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Popover: место сверху', () => {
  it('случай из баг-репорта: под шапкой места сверху меньше — открывается вниз', () => {
    header(84)
    // Снизу 912 − 515 − 4 − 8 = 385, сверху 465 − 4 − (84 + 4) = 373: вниз.
    expect(open(anchorAt(465, 515), 420)).toEqual({ top: '519px', max: '385px', layered: false })
  })

  it('якорь у низа экрана — вверх, но не выше низа шапки + 4', () => {
    header(84)
    // Сверху 820 − 4 − 88 = 728 < 900: прижимается к 88, а не к 8.
    expect(open(anchorAt(820, 860), 900)).toEqual({ top: '88px', max: '728px', layered: false })
  })

  it('без шапки — граница 8px от края экрана', () => {
    expect(open(anchorAt(820, 860), 900)).toEqual({ top: '8px', max: '808px', layered: false })
  })

  it('без шапки случай из баг-репорта открывается вверх (сверху места больше)', () => {
    // Сверху 465 − 4 − 8 = 453 > 385 снизу: вверх, top = 461 − 420 = 41.
    expect(open(anchorAt(465, 515), 420)).toEqual({ top: '41px', max: '453px', layered: false })
  })

  it('якорь в слое с position: fixed — граница 8px даже при шапке', () => {
    header(84)
    const layer = document.createElement('div')
    layer.style.position = 'fixed'
    document.body.append(layer)

    expect(open(anchorAt(820, 860, layer), 900)).toEqual({ top: '8px', max: '808px', layered: true })
  })

  it('якорь в слое с z-index выше выпадашек — граница 8px даже при шапке', () => {
    header(84)
    const layer = document.createElement('div')
    layer.style.position = 'relative'
    layer.style.zIndex = '50'
    document.body.append(layer)

    expect(open(anchorAt(820, 860, layer), 900)).toEqual({ top: '8px', max: '808px', layered: true })
  })

  it('z-index не выше выпадашек — не слой, граница от шапки', () => {
    header(84)
    const layer = document.createElement('div')
    layer.style.position = 'relative'
    layer.style.zIndex = '10'
    document.body.append(layer)

    expect(open(anchorAt(820, 860, layer), 900)).toEqual({ top: '88px', max: '728px', layered: false })
  })
})

describe('Popover: Tab с последнего элемента', () => {
  // Страница: кнопка до якоря, якорь, за ним соседняя «ячейка сетки» (tabindex -1), потом обычная кнопка. Кнопка до
  // якоря ловит потерю точки отсчёта (якорь с -1 выпал бы из списка — фокус ушёл бы на неё). В jsdom нет раскладки —
  // элементы «видимы» (getClientRects не пуст), иначе фокусируемых не найдётся.
  function page(anchorTabIndex?: number) {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const make = (text: string, tabIndex?: number) => {
      const button = document.createElement('button')
      button.textContent = text
      if (tabIndex !== undefined) button.tabIndex = tabIndex
      document.body.append(button)
      return button
    }
    make('раньше')
    const anchor = make('якорь', anchorTabIndex)
    make('соседняя ячейка', -1)
    const next = make('дальше')
    const onClose = vi.fn()
    render(<Popover anchor={{ current: anchor }} open onClose={onClose} role="dialog" label="Окошко"><button>первая</button><button>последняя</button></Popover>)
    return { anchor, next, onClose }
  }

  it.each([
    ['якорь в порядке Tab', undefined],
    ['якорь сам с tabindex -1 (ячейка сетки) — всё равно точка отсчёта', -1],
  ])('%s: фокус на следующий элемент с tabindex ≥ 0, а не на соседний с -1; поповер закрывается', (_, tabIndex) => {
    const { next, onClose } = page(tabIndex)
    const last = screen.getByRole('button', { name: 'последняя' })
    last.focus()

    fireEvent.keyDown(last, { key: 'Tab' })

    expect(document.activeElement).toBe(next)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Shift+Tab с первого — фокус на якорь', () => {
    const { anchor, onClose } = page()
    const first = screen.getByRole('button', { name: 'первая' })
    first.focus()

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })

    expect(document.activeElement).toBe(anchor)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
