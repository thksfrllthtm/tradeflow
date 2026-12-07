import { xmasOn } from './season'

// Гирлянда вдоль нижнего края шапки. Лежит внутри шапки (у .app-header position: relative).
// Нить крепится на 7px выше нижней кромки шапки при любой её высоте (top: calc(100% - 21px) в xmas.css).
export function Garland() {
  if (!xmasOn) return null
  const layer = (file: string, cls = '') => (
    <i className={cls} style={{ backgroundImage: `url(/xmas/${file})` }} />
  )
  return (
    <div className="xmas-garland" aria-hidden="true">
      {layer('garland-fir.svg')}
      {layer('garland-ornaments.svg', 'xmas-orn')}
      {layer('garland-lights-1.svg', 'xmas-b1')}
      {layer('garland-lights-2.svg', 'xmas-b2')}
      {layer('garland-lights-3.svg', 'xmas-b3')}
    </div>
  )
}
