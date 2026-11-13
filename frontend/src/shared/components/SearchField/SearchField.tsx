import { InputHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react'
import { CloseIcon, SearchIcon } from '../icons'
import { IconButton } from '../Button/Button'
import './SearchField.css'

// Поле поиска: значок слева, своя кнопка очистки справа (системный крестик браузера скрыт в SearchField.css).
// Вид — .dir-search; className — для раскладки на месте (ширина, отступы).
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'children'> & {
  value: string
  onChange: (value: string) => void
  // Подпись для скринридера (aria-label поля).
  label: string
  className?: string
  inputRef?: Ref<HTMLInputElement>
  // Дополнительно внутри поля, например спиннер поиска.
  children?: ReactNode
}

export function SearchField({ value, onChange, label, className, inputRef, children, onKeyDown, ...rest }: Props) {
  function clear(event: MouseEvent<HTMLButtonElement>) {
    onChange('')
    // Кнопка очистки исчезает — фокус возвращается в поле.
    event.currentTarget.closest('.dir-search')?.querySelector('input')?.focus()
  }
  return <label className={className ? `dir-search ${className}` : 'dir-search'}>
    <SearchIcon />
    <input {...rest} ref={inputRef} type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label={label}
      onKeyDown={onKeyDown && ((event) => {
        onKeyDown(event)
        // Своя обработка клавиш (Escape закрывает список и т.п.) — браузер не стирает поле по Escape сам.
        if (event.key === 'Escape') event.preventDefault()
      })} />
    {children}
    {value && <IconButton size="xs" tone="ghost" className="dir-search-clear" label="Очистить поиск" onClick={clear}><CloseIcon /></IconButton>}
  </label>
}
