import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Общие стили — до App: стили страниц подключаются после них и при равной специфичности побеждают.
import '@/shared/styles/base.css'
import '@/shared/styles/app-shell.css'
import '@/shared/styles/sheet.css'
import { App } from '@/app/App'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { TooltipLayer } from '@/shared/components/Tooltip/Tooltip'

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider>
      <App />
      <TooltipLayer />
    </ConfirmProvider>
  </StrictMode>,
)
