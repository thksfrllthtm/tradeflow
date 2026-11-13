import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

type Tip = { text: string; top: number; left: number; below: boolean }

// Подсказка у кнопок без текста (только значок): у кнопки атрибут data-tip="…" вместо title.
// Не data-tooltip: его перехватывает jsuites (библиотека листа) и рисует вторую, свою подсказку у курсора.
// Один слой на приложение (main.tsx): показывается при наведении (через 400 мс) и при фокусе с клавиатуры,
// прячется при уходе, нажатии и Esc. IconButton ставит data-tip сам — из label.
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null)
  useEffect(() => {
    let timer = 0
    let current: HTMLElement | null = null
    const show = (element: HTMLElement) => {
      const text = element.dataset.tip
      if (!text) return
      const box = element.getBoundingClientRect()
      const below = box.top < 40
      setTip({ text, top: below ? box.bottom + 6 : box.top - 6, left: box.left + box.width / 2, below })
    }
    const hide = () => { window.clearTimeout(timer); current = null; setTip(null) }
    const target = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null)
    const over = (event: Event) => {
      const element = target(event)
      if (element === current) return
      hide()
      if (!element) return
      current = element
      timer = window.setTimeout(() => show(element), 400)
    }
    const focus = (event: FocusEvent) => {
      const element = target(event)
      // Фокус может быть на поле внутри подсказываемого элемента (скрытое поле в кнопке выбора файла).
      if (element && event.target instanceof Element && event.target.matches(':focus-visible')) { current = element; show(element) }
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') hide() }
    document.addEventListener('pointerover', over)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', hide)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', hide, true)
    return () => {
      hide()
      document.removeEventListener('pointerover', over)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])
  if (!tip) return null
  return createPortal(<div className={tip.below ? 'tooltip below' : 'tooltip'} role="tooltip" style={{ top: tip.top, left: tip.left }}>{tip.text}</div>, document.body)
}
