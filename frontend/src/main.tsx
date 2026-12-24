import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
// Общие стили — до App: стили страниц подключаются после них и при равной специфичности побеждают.
import '@/shared/styles/base.css'
import '@/shared/styles/app-shell.css'
import '@/shared/styles/sheet.css'
import '@/shared/xmas/xmas.css'
import { App } from '@/app/App'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { TooltipLayer } from '@/shared/components/Tooltip/Tooltip'
import { Snowfall } from '@/shared/xmas/Snowfall'
import { xmasOn } from '@/shared/xmas/season'

// Новогодний значок вкладки: /tradeflow-c*.svg|png из index.html → /xmas/tradeflow-ny-hat*.
if (xmasOn) document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')
  .forEach((link) => { link.href = link.getAttribute('href')!.replace('/tradeflow-c', '/xmas/tradeflow-ny-hat') })
// Снег выключен кнопкой в шапке (SnowToggle) — прячем до первого рендера.
try {
  if (localStorage.getItem('xmas.snow') === '0') document.documentElement.classList.add('xmas-no-snow')
} catch { /* без localStorage — снег идёт */ }

// После деплоя старые файлы сборки пропадают: открытая вкладка не может догрузить таблицу или pdf.js — обновляем страницу.
// Не чаще раза в 10 секунд, чтобы не уйти в бесконечную перезагрузку, если файла нет и в новой сборке.
window.addEventListener('vite:preloadError', (event) => {
  try {
    const last = Number(sessionStorage.getItem('preload-reload') ?? 0)
    if (Date.now() - last < 10_000) return
    sessionStorage.setItem('preload-reload', String(Date.now()))
  } catch { /* без sessionStorage — просто обновляем */ }
  event.preventDefault()
  window.location.reload()
})

// Переключатель тестовых пользователей — только в разработке: в рабочей сборке import.meta.env.DEV = false, модуль вырезается.
const DevUserSwitcher = import.meta.env.DEV ? lazy(() => import('@/dev/DevUserSwitcher')) : null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider>
      <App />
      <TooltipLayer />
      <Snowfall />
      {DevUserSwitcher && <Suspense fallback={null}><DevUserSwitcher /></Suspense>}
    </ConfirmProvider>
  </StrictMode>,
)
