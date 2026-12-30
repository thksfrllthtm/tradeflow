import { ReactNode } from 'react'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { paths } from '@/shared/router/router'

// Строка заголовка страницы партии: «Все партии», название, пояснение рядом и кнопки шага справа — они видны при любой высоте окна.
export function BatchHead({ title, actions, children }: { title: string; actions?: ReactNode; children?: ReactNode }) {
  return <header className="gl-head">
    <BackLink href={paths.gloves}>Все партии</BackLink>
    <h1>{title}</h1>
    {children}
    {actions && <div className="gl-actions">{actions}</div>}
  </header>
}
