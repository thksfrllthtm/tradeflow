import { xmasOn } from './season'

// Ёлки с подарками по нижним углам пустого состояния чата; при ширине области меньше 780px скрыты (xmas.css).
export function EmptyScene() {
  if (!xmasOn) return null
  return (
    <div className="xmas-scene" aria-hidden="true">
      <img className="left" src="/xmas/scene-empty-left.svg" alt="" width={181} height={80} />
      <img className="right" src="/xmas/scene-empty-right.svg" alt="" width={186} height={114} />
    </div>
  )
}
