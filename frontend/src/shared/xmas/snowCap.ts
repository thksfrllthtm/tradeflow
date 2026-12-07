// Снежная «шапка» на верхней кромке карточки: неровный белый сугробик с серо-голубым контуром.
// Использование (ширина w — в пикселях, seed — любое число, чтобы шапки отличались):
//   const d = snowCapPath(w, seed)
//   <svg width={w} height={18} viewBox={`0 -9 ${w} 18`} style={{ position:'absolute', left, top: -9, pointerEvents:'none' }} aria-hidden>
//     <path d={d} fill="#fff" stroke="#cfdbe8" strokeWidth=".9" strokeLinejoin="round" />
//   </svg>
// Базовая линия (y=0 пути) = верхняя кромка карточки.
const ss = (t: number) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t) }

// Высота снега над кромкой карточки в точке dx шапки (верх пути — y = −snowTop). По ней фигурки встают на снег.
export function snowTop(dx: number, w: number, seed = 0): number {
  const tp = ss(Math.min(dx, w - dx) / 20)
  return tp * (4 + 3 * (0.5 + 0.5 * Math.sin(dx / 17 + seed)) + 2 * (0.5 + 0.5 * Math.sin(dx / 7 + seed * 2))) - 1
}

export function snowCapPath(w: number, seed = 0): string {
  const top: [number, number][] = [], bot: [number, number][] = []
  for (let dx = 0; dx <= w; dx += 6) {
    const tp = ss(Math.min(dx, w - dx) / 20)
    const d = tp * (3 + 4 * (0.5 + 0.5 * Math.sin(dx / 9 + seed * 1.7)))
    top.push([dx, -snowTop(dx, w, seed)]); bot.push([dx, 1 + d])
  }
  const pts = top.concat(bot.reverse())
  return 'M' + pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L') + 'Z'
}
