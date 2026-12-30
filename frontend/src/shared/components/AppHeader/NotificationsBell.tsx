import { useEffect, useState, useSyncExternalStore } from 'react'
import { AppNotification, NOTIFICATIONS_PAGE, notificationsApi } from '@/shared/api/notificationsApi'
import { formatRuTime } from '@/shared/lib/dates'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { IconButton } from '../Button/Button'
import { BellIcon } from '../icons'
import { Menu, MenuItem, usePopover } from '../Popover/Popover'

const POLL_MS = 30_000

// Уведомления вошедшего — одни на приложение, а не в компоненте: шапка у каждой страницы своя, и при переходе счётчик
// иначе пропадал бы до ответа сервера. items: null — ещё не пришли; more — есть более старые.
type State = { userId: number; items: AppNotification[] | null; unread: number; more: boolean }
const empty = (userId: number): State => ({ userId, items: null, unread: 0, more: false })
let state = empty(0)
// Идущий запрос списка (два сразу не идут) и идущая отметка «прочитано» (список запрашивается после неё, иначе вернул бы прежнее).
let loading: Promise<void> | null = null
let reading: Promise<unknown> | null = null
// Растёт при отметке «прочитано» и смене пользователя: ответ, запрошенный до них, устарел и отбрасывается.
let version = 0

const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function update(next: State) { state = next; listeners.forEach((listener) => listener()) }

// Первая страница, с before — более старые. Ошибка молча пропускается: остаётся прежнее, следующий опрос повторит.
function load(before?: number): Promise<void> {
  if (loading) return loading
  const started = version
  const mine = (reading ? reading.then(() => notificationsApi.list(before)) : notificationsApi.list(before)).then(({ items, unread }) => {
    if (started !== version) return
    const known = state.items ?? [], full = items.length >= NOTIFICATIONS_PAGE
    if (before) return update({ ...state, items: [...known, ...items], unread, more: full })
    // Догруженные более старые остаются под свежей первой страницей, если между ними нет пропуска.
    const seam = full ? known.findIndex((item) => item.id === items[items.length - 1].id) : -1
    update(seam < 0 ? { ...state, items, unread, more: full } : { ...state, items: [...items, ...known.slice(seam + 1)], unread })
  }).catch(() => {}).finally(() => { if (loading === mine) loading = null })
  loading = mine
  return mine
}

async function loadOlder() {
  await loading
  await load(state.items?.at(-1)?.id)
}

// Отметить прочитанным одно уведомление или все (без item): сразу на экране, запрос — в фоне; не дошёл — вернёт следующий опрос.
function markRead(item?: AppNotification) {
  if (item?.readAt) return
  version++
  const readAt = new Date().toISOString()
  update({ ...state, items: state.items?.map((note) => note.readAt || (item && note.id !== item.id) ? note : { ...note, readAt }) ?? null, unread: item ? Math.max(0, state.unread - 1) : 0 })
  const mine = Promise.all([reading, notificationsApi.read(item?.id).catch(() => {})]).finally(() => { if (reading === mine) reading = null })
  reading = mine
}

// Вошёл другой — прежние уведомления не его.
function switchUser(userId: number) {
  if (state.userId === userId) return
  version++
  loading = reading = null
  update(empty(userId))
}

// Ответы клиента по накладной импортёра: принял, отклонил, отменил приёмку.
const clientAnswerKinds = ['client_bill_accepted', 'client_bill_rejected', 'client_bill_undone']
// Накладные, которые получатель видит в своей «Приёмке»: клиент — от импортёра, логист — от клиента или поставщика.
const acceptanceKinds = ['client_bill_sent', 'client_bill_recalled', 'cargo_bill_sent', 'cargo_bill_added', 'cargo_bill_recalled']

// Куда ведёт щелчок: накладная от логистики — в неё («Приёмка» импортёра); ответ клиента по накладной — в заказ, если сервер
// его назвал (импортёр создал заказ сам и видит свою накладную клиенту там), иначе — в «Приёмку»: коды — в накладной от
// логистики; накладная клиенту от импортёра и логисту от клиента — в «Приёмку» получателя (накладной уже нет — в её список);
// коды отключённого импортёра (администратору; billId — id импортёра) — в «Приёмку» этого импортёра;
// остальное, в том числе решение по своей накладной, — в заказ (нет его — в список заказов).
function noteHref({ kind, fileId, billId, importerBillId }: AppNotification) {
  if (kind === 'importer_bill' || kind === 'importer_bill_recalled') return paths.importerShipments({ id: billId ?? undefined })
  if (clientAnswerKinds.includes(kind) && !fileId) return paths.importerShipments({ id: importerBillId || undefined })
  if (acceptanceKinds.includes(kind)) return paths.acceptance({ id: billId ?? undefined })
  if (kind === 'importer_stock' && billId) return paths.importerShipments({ importer: billId })
  return paths.marking(fileId)
}

// «только что», «5 мин назад», сегодня — «2 ч назад», «вчера, 18:20», раньше — «20.12» (другой год — «20.12.2025»).
export function noteTime(iso: string, now: Date) {
  const date = new Date(iso)
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1) return 'только что'
  if (minutes < 60) return `${minutes} мин назад`
  if (date.toDateString() === now.toDateString()) return `${Math.floor(minutes / 60)} ч назад`
  if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return `вчера, ${formatRuTime(date)}`
  return date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? { day: '2-digit', month: '2-digit' } : undefined)
}

// Колокольчик в шапке: счётчик непрочитанных и окно со списком уведомлений «Маркировок». Опрашивает сервер раз в 30 секунд,
// пока вкладка видна, при возвращении на неё — сразу.
export function NotificationsBell({ userId }: { userId: number }) {
  const menu = usePopover()
  const [older, setOlder] = useState(false)
  const current = useSyncExternalStore(subscribe, () => state)
  const { items, unread, more } = current.userId === userId ? current : empty(userId)
  useEffect(() => {
    switchUser(userId)
    const poll = () => { if (!document.hidden) void load() }
    poll()
    const timer = window.setInterval(poll, POLL_MS)
    document.addEventListener('visibilitychange', poll)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', poll) }
  }, [userId])

  const now = new Date()
  return <>
    <IconButton ref={menu.anchor} tone="ghost" className={menu.open ? 'app-header-bell open' : 'app-header-bell'} tooltip="Уведомления"
      label={unread > 0 ? `Уведомления: ${unread} ${plural(unread, 'непрочитанное', 'непрочитанных', 'непрочитанных')}` : 'Уведомления'}
      aria-haspopup="menu" aria-expanded={menu.open} onClick={() => { if (!menu.open) void load(); menu.toggle() }}>
      <BellIcon size={20} />
      {unread > 0 && <span className="app-header-bell-count">{unread > 99 ? '99+' : unread}</span>}
    </IconButton>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" width={360} label="Уведомления" className="app-menu-pop app-notes">
      <div className="app-notes-head">
        <b>Уведомления</b>
        {unread > 0 && <button type="button" role="menuitem" className="button-link" onClick={() => markRead()}>Прочитать все</button>}
      </div>
      <div className="app-notes-list" role="none">
        {items?.map((item) => <Link key={item.id} href={noteHref(item)} search refresh role="menuitem" className={item.readAt ? 'menu-item app-note' : 'menu-item app-note unread'}
          onClick={() => { markRead(item); menu.close() }}>
          <span className="app-note-title">{!item.readAt && <span className="sr-only">Не прочитано: </span>}{item.title}</span>
          <small>{item.detail && `${item.detail} · `}<time dateTime={item.createdAt}>{noteTime(item.createdAt, now)}</time></small>
        </Link>)}
        {!items?.length && <p className="app-notes-empty">{items ? 'Уведомлений пока нет' : 'Загружаем…'}</p>}
        {more && <MenuItem keepOpen className="app-notes-more" disabled={older} onClick={() => { setOlder(true); void loadOlder().finally(() => setOlder(false)) }}>{older ? 'Загружаем…' : 'Показать ещё'}</MenuItem>}
      </div>
    </Menu>
  </>
}
