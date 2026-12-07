import { Icon, IconName, iconPaths } from '@/shared/components/icons'
import './IconsPage.css'

// Витрина иконок — только для разработки (/dev/icons, подключается в App при import.meta.env.DEV;
// в рабочую сборку не попадает). Все иконки набора в размерах 14, 16, 20, 24.
const SIZES = [14, 16, 20, 24]
// Дорисованные на шаге 5 — помечены, чтобы отличать от утверждённого набора.
const DRAWN = new Set<IconName>(['Share', 'BookmarkPlus', 'BookmarkCheck', 'StateError', 'StateWarn', 'StateOff', 'StateTodo', 'Shield', 'Document', 'Filter'])

export default function IconsPage() {
  const names = Object.keys(iconPaths) as IconName[]
  return <main className="dev-icons">
    <h1>Иконки TradeFlow</h1>
    <p>Сетка 16, только контур, толщина линии на экране 1.5px. Пунктир — дорисовано (нет в утверждённом наборе).</p>
    <div className="dev-icons-grid">
      {names.map((name) => <figure key={name} className={DRAWN.has(name) ? 'drawn' : undefined}>
        <div className="dev-icons-row">{SIZES.map((size) => <span key={size} title={`${size}px`}><Icon name={name} size={size} /></span>)}</div>
        <figcaption>{name}Icon</figcaption>
      </figure>)}
    </div>
  </main>
}
