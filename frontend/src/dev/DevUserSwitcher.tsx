import { useEffect, useRef, useState } from 'react'
import { authApi } from '@/features/auth/authApi'
import { authErrorMessage } from '@/features/auth/authErrorMessage'
import { Button } from '@/shared/components/Button/Button'
import { mayLeave, paths, usePathname } from '@/shared/router/router'
import './DevUserSwitcher.css'

// Быстрый вход под тестовыми пользователями — только для разработки (подключается в main.tsx при import.meta.env.DEV;
// в рабочую сборку не попадает). Список — VITE_DEV_USERS в frontend/.env.development.local, файл не в репозитории.
type DevUser = { name: string; email: string; password: string }

const OPEN_KEY = 'dev.userSwitcherOpen'

const isDevUser = (value: unknown): value is DevUser => {
  const user = value as Partial<DevUser> | null
  return [user?.name, user?.email, user?.password].every((field) => typeof field === 'string' && field !== '')
}

// Пустая переменная — панели нет; ошибка в ней — текст в панели (само значение не показываем: в нём пароли).
export function parseDevUsers(raw: string | undefined): { users: DevUser[]; error: string } {
  if (!raw?.trim()) return { users: [], error: '' }
  try {
    const value: unknown = JSON.parse(raw)
    if (Array.isArray(value) && value.every(isDevUser)) return { users: value, error: '' }
  } catch { /* не JSON — тот же текст ниже */ }
  return { users: [], error: 'VITE_DEV_USERS: нужен JSON-массив в одну строку с полями name, email, password' }
}

// Фото смет и файлы сверки. Ошибка или занятая база вход не держат.
async function clearDatabases() {
  if (typeof indexedDB === 'undefined') return
  const databases = await indexedDB.databases()
  await Promise.all(databases.map(({ name }) => name && new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = request.onerror = request.onblocked = () => resolve()
  })))
}

function clearStorages() {
  try {
    const open = localStorage.getItem(OPEN_KEY)
    localStorage.clear()
    sessionStorage.clear()
    if (open !== null) localStorage.setItem(OPEN_KEY, open)
  } catch { /* хранилище недоступно — чистить нечего */ }
}

export default function DevUserSwitcher() {
  const [{ users, error: configError }] = useState(() => parseDevUsers(import.meta.env.VITE_DEV_USERS))
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) === '1' } catch { return false } })
  const [currentEmail, setCurrentEmail] = useState('')
  const [busyEmail, setBusyEmail] = useState('')
  const [error, setError] = useState('')
  const pathname = usePathname()
  const hasUsers = users.length > 0

  // Кто вошёл — спрашиваем при каждой смене адреса: обычный вход и выход всегда его меняют (/login ↔ страница).
  useEffect(() => {
    if (!hasUsers) return
    let active = true
    authApi.me().then((user) => user.email, () => '').then((email) => { if (active) setCurrentEmail(email.toLowerCase()) })
    return () => { active = false }
  }, [pathname, hasUsers])

  // Переключение уже спросило о несохранённом (mayLeave) — второй вопрос, браузерный, не нужен. Слушатель — с появления панели:
  // Chrome вызывает их в порядке добавления, а страницы добавляют свои позже, когда появляются правки.
  const leaving = useRef(false)
  useEffect(() => {
    const beforeUnload = (event: Event) => { if (leaving.current) event.stopImmediatePropagation() }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [])

  if (!hasUsers && !configError) return null

  const isCurrent = (user: DevUser) => user.email.trim().toLowerCase() === currentEmail
  const current = users.find(isCurrent)

  function toggle() {
    setOpen(!open)
    try { localStorage.setItem(OPEN_KEY, open ? '0' : '1') } catch { /* не запомнится — не страшно */ }
  }

  async function switchTo(user: DevUser) {
    // Как при «Выйти»: страница с несохранёнными правками сначала досылает их или спрашивает.
    if (!mayLeave({ logout: true, proceed: () => void switchTo(user) })) return
    setError('')
    setBusyEmail(user.email)
    try {
      await authApi.login(user.email, user.password)
    } catch (reason) {
      setError(`${user.name}: ${authErrorMessage(reason, 'Не удалось войти')}`)
      setBusyEmail('')
      return
    }
    await clearDatabases().catch(() => {})
    // Полная перезагрузка сбрасывает всё, что в памяти. Хранилища чистим последними, на pagehide: открытая смета
    // при закрытии страницы ещё раз пишет свой черновик.
    window.addEventListener('pagehide', clearStorages, { once: true })
    leaving.current = true
    window.location.assign(paths.home)
  }

  return <aside className="dev-users" aria-label="Тестовые пользователи">
    {open && <div className="dev-users-list">
      {configError && <p className="error" role="alert">{configError}</p>}
      {users.map((user) => <Button key={user.email} size="sm" variant={isCurrent(user) ? 'primary' : 'secondary'} aria-current={isCurrent(user) || undefined}
        title={user.email} loading={busyEmail === user.email} disabled={busyEmail !== ''} onClick={() => void switchTo(user)}>{user.name}</Button>)}
      {error && <p className="error" role="alert">{error}</p>}
    </div>}
    <button type="button" className="secondary sm" aria-expanded={open} onClick={toggle}>DEV: {current?.name ?? 'пользователи'} {open ? '▾' : '▴'}</button>
  </aside>
}
