import { InputHTMLAttributes, useLayoutEffect, useRef, useState } from 'react'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  // Значение — как хранится: без пробелов, дробная часть через точку («66974.8»).
  value: string
  onChange: (value: string) => void
}

// Числовое поле: без фокуса — через общий форматтер («66 974,8»), при вводе — без пробелов-разрядов.
// Принимает и запятую, и точку; наружу отдаёт значение с точкой.
export function NumberField({ value, onChange, onFocus, onBlur, ...rest }: Props) {
  const [focused, setFocused] = useState(false)
  const reselect = useRef<HTMLInputElement | null>(null)
  const typed = value.replace('.', ',')
  useLayoutEffect(() => {
    reselect.current?.select()
    reselect.current = null
  }, [focused])
  return <input
    {...rest}
    inputMode="decimal"
    value={focused ? typed : formatRuNumber(value)}
    onFocus={(event) => {
      // Вход по Tab выделяет весь текст, а смена «1 000» → «1000» выделение сбрасывает: возвращаем его сразу
      // после смены текста, иначе ввод дописывается в конец вместо замены. Текст не меняется — браузер справится сам.
      const input = event.currentTarget
      const all = input.selectionStart === 0 && input.selectionEnd === input.value.length
      reselect.current = all && input.value !== typed ? input : null
      setFocused(true)
      onFocus?.(event)
    }}
    onBlur={(event) => { setFocused(false); onBlur?.(event) }}
    onChange={(event) => onChange(normalizeNumberInput(event.target.value))}
  />
}

// Ввод «66 974,8» или «66974.8» → «66974.8».
export const normalizeNumberInput = (text: string) => text.replace(/[\s\u00a0]/g, '').replace(',', '.')
