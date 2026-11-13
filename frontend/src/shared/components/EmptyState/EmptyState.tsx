import { ReactNode } from 'react'

// Текст, когда поиск или фильтр ничего не нашли (один на весь сайт).
export const NOTHING_FOUND = 'Ничего не найдено. Измените поиск или фильтр.'
// Короткий вариант — во всплывающих списках (поиск в поле, меню).
export const NOTHING_FOUND_SHORT = 'Ничего не найдено'

// compact — таблица внутри панели или окна: отступ 16px 12px вместо 48px 20px.
type RowProps = { colSpan: number; compact?: boolean; children?: ReactNode }

// Пустая таблица: одна строка на всю ширину. Без текста — «Ничего не найдено. Измените поиск или фильтр.»
export function EmptyRow({ colSpan, compact, children = NOTHING_FOUND }: RowProps) {
  return <tr><td className={compact ? 'dir-empty compact' : 'dir-empty'} colSpan={colSpan}>{children}</td></tr>
}

// size="page" — пустая страница целиком: значок 56 (иконка 24), заголовок --fs-xl, отступ 32px. Без него — блок внутри страницы.
type CardProps = { icon?: ReactNode; title: ReactNode; text?: ReactNode; action?: ReactNode; size?: 'block' | 'page'; className?: string; children?: ReactNode }

// Пустой экран: карточка со значком, заголовком, пояснением и кнопкой.
export function EmptyState({ icon, title, text, action, size = 'block', className, children }: CardProps) {
  const classes = ['card', size === 'page' ? 'empty-state page' : 'card-pad-lg empty-state', className].filter(Boolean).join(' ')
  return <section className={classes}>
    {icon && <span className={size === 'page' ? 'icon-tile xl empty-state-icon' : 'icon-tile lg empty-state-icon'} aria-hidden="true">{icon}</span>}
    <h2 className="empty-state-title">{title}</h2>
    {text && <p className="empty-state-text">{text}</p>}
    {children}
    {action}
  </section>
}
