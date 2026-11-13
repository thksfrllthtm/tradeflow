import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Общие стили — до App: стили страниц подключаются после них и при равной специфичности побеждают.
import '@/shared/styles/base.css'
import '@/shared/styles/app-shell.css'
import '@/shared/styles/sheet.css'
import { App } from '@/app/App'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { TooltipLayer } from '@/shared/components/Tooltip/Tooltip'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider>
      <App />
      <TooltipLayer />
    </ConfirmProvider>
  </StrictMode>,
)
