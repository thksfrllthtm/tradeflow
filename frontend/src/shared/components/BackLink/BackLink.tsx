import { ReactNode } from 'react'
import { ChevronLeftIcon } from '@/shared/components/icons'
import { Link } from '@/shared/router/Link'

// Ссылка «назад» над заголовком страницы: вторичная sm со стрелкой влево. href — переход, иначе onClick (кнопка).
export function BackLink({ href, onClick, children }: { href?: string; onClick?: () => void; children: ReactNode }) {
  const content = <><ChevronLeftIcon size={14} />{children}</>
  return href ? <Link className="secondary sm back-link" href={href}>{content}</Link>
    : <button type="button" className="secondary sm back-link" onClick={onClick}>{content}</button>
}
