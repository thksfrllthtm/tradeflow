// Кнопка в шапке: выключить/включить падающий снег (Snowfall). Выбор хранится в localStorage 'xmas.snow' ('0' — выключен),
// снег прячет класс xmas-no-snow на <html> (xmas.css); при загрузке класс ставит main.tsx.
import { useState } from 'react'
import { SnowflakeIcon } from '@/shared/components/icons'
import { xmasOn } from './season'

export function SnowToggle() {
  const [snowOn, setSnowOn] = useState(() => !document.documentElement.classList.contains('xmas-no-snow'))
  if (!xmasOn) return null

  const toggle = () => {
    const next = !snowOn
    setSnowOn(next)
    document.documentElement.classList.toggle('xmas-no-snow', !next)
    try { localStorage.setItem('xmas.snow', next ? '1' : '0') } catch { /* без localStorage — только до перезагрузки */ }
  }
  const label = snowOn ? 'Выключить снег' : 'Включить снег'
  return (
    <button type="button" className="icon-button ghost app-header-snow" onClick={toggle} aria-pressed={snowOn} aria-label={label} title={label}>
      <SnowflakeIcon />
    </button>
  )
}
