import { ReactNode } from 'react'

// Текст, когда поиск или фильтр ничего не нашли (один на весь сайт).
export const NOTHING_FOUND = 'Ничего не найдено. Измените поиск или фильтр.'

type RowProps = { colSpan: number; children?: ReactNode }

// Пустая таблица: одна строка на всю ширину. Без текста — «Ничего не найдено. Измените поиск или фильтр.»
export function EmptyRow({ colSpan, children = NOTHING_FOUND }: RowProps) {
  return <tr><td className="dir-empty" colSpan={colSpan}>{children}</td></tr>
}

type CardProps = { icon?: ReactNode; title: ReactNode; text?: ReactNode; action?: ReactNode; className?: string; children?: ReactNode }

// Пустой экран: карточка со значком, заголовком, пояснением и кнопкой.
export function EmptyState({ icon, title, text, action, className, children }: CardProps) {
  return <section className={className ? `card card-pad-lg empty-state ${className}` : 'card card-pad-lg empty-state'}>
    {icon && <span className="icon-tile lg empty-state-icon" aria-hidden="true">{icon}</span>}
    <h2 className="empty-state-title">{title}</h2>
    {text && <p className="empty-state-text">{text}</p>}
    {children}
    {action}
  </section>
}
