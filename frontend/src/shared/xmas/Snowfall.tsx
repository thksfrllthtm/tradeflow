// Снег на весь экран. Вставлен ОДИН раз в main.tsx.
// Только CSS-анимация transform/opacity; значения (размеры, цвета, скорости) не менять.
import { useEffect, useState } from 'react'
import { xmasOn } from './season'

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const COLORS = ['#b4cde2', '#c3d8e9', '#ffffff', '#b4cde2']
const SIZES = [2, 3, 3, 4, 4, 5]

export function Snowfall() {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    setCount(reduce ? 0 : window.innerWidth < 768 ? 24 : 64)
  }, [])
  if (!xmasOn || !count) return null

  const rnd = mulberry32(33)
  const flakes = Array.from({ length: count }, (_, i) => {
    const s = SIZES[Math.floor(rnd() * SIZES.length)]
    const dur = 13 + rnd() * 13 - s
    return {
      left: rnd() * 99, s, dur,
      delay: -rnd() * dur,
      dx: (rnd() * 2 - 1) * 70,
      o: Math.min(0.95, 0.45 + s * 0.1),
      bg: COLORS[i % 4],
    }
  })

  return (
    <div className="xmas-snow" aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          className="xmas-flake"
          style={{
            left: `${f.left}%`, width: f.s, height: f.s, background: f.bg,
            animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`,
            ['--dx' as string]: `${f.dx}px`, ['--o' as string]: f.o,
          }}
        />
      ))}
    </div>
  )
}
