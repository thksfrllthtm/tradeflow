import { AnchorHTMLAttributes, MouseEvent } from 'react'
import { navigate } from './router'

// Ссылка внутри приложения: обычный клик переходит без перезагрузки,
// Ctrl/⌘-клик и средняя кнопка открывают страницу в новой вкладке. search — переход и при том же пути, но другой строке
// запроса (как у navigate); refresh — страница открывается заново и при том же адресе.
export function Link({ href, search, refresh, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; search?: true; refresh?: true }) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(href, { search, refresh })
  }
  return <a href={href} onClick={handleClick} {...rest} />
}
