import { xmasOn } from './season'
import { snowCapPath, snowTop } from './snowCap'

// Размеры рисунков из /public/xmas/: вторая сторона фигурки — по пропорциям.
const sizes = { 'tree.svg': [90, 122], 'snowman.svg': [70, 100], 'gift-red.svg': [40, 40], 'gift-blue.svg': [40, 40], 'gift-green.svg': [40, 40], 'gift-cream.svg': [40, 40] } as const

export type SnowCap = { left: number; width: number; seed: number }
export type SnowFigure = { src: keyof typeof sizes; cx: number } & ({ width: number } | { height: number })

// Снежные шапки на верхней кромке карточки и фигурки на них (стоят на поверхности снега, под каждой сугробик).
// Кладётся внутрь карточки с position: relative; в потоке ничего не занимает.
export function SnowDecor({ caps, figures = [] }: { caps: SnowCap[]; figures?: SnowFigure[] }) {
  if (!xmasOn) return null
  return (
    <div className="xmas-decor" aria-hidden="true">
      {caps.map((cap, i) => (
        <svg key={i} className="xmas-cap" width={cap.width} height={18} viewBox={`0 -9 ${cap.width} 18`} style={{ left: cap.left }}>
          <path d={snowCapPath(cap.width, cap.seed)} fill="#fff" stroke="#cfdbe8" strokeWidth=".9" strokeLinejoin="round" />
        </svg>
      ))}
      {figures.map((figure, i) => {
        const [w0, h0] = sizes[figure.src]
        const w = 'width' in figure ? figure.width : figure.height * w0 / h0
        const h = 'height' in figure ? figure.height : figure.width * h0 / w0
        const ground = groundUnder(caps, figure.cx, w) - 1 // на 1px в снег — не висит над ним
        return [
          <span key={`d${i}`} className="xmas-drift" style={{ left: figure.cx - (w + 6) / 2, width: w + 6, bottom: `calc(100% + ${ground - 2}px)` }} />,
          <img key={`f${i}`} className="xmas-fig" src={`/xmas/${figure.src}`} alt="" width={w} height={h} style={{ left: figure.cx - w / 2, bottom: `calc(100% + ${ground}px)` }} />,
        ]
      })}
    </div>
  )
}

// Поверхность снега под фигуркой: самая низкая точка шапки по ширине фигурки (стоит в снегу, а не парит над впадиной).
function groundUnder(caps: SnowCap[], cx: number, w: number): number {
  const cap = caps.find((c) => cx >= c.left && cx <= c.left + c.width)
  if (!cap) return 4
  let low = Infinity
  for (let x = cx - w / 2; x <= cx + w / 2; x += 2) low = Math.min(low, snowTop(Math.max(0, Math.min(cap.width, x - cap.left)), cap.width, cap.seed))
  return low
}
