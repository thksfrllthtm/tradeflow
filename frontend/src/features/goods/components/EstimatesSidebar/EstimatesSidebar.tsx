import { useRef, useState } from 'react'
import { Link } from '@/shared/router/Link'
import { GoodsEstimateSummary } from '@/shared/types/goods'
import { estimateSubtitle } from '@/shared/lib/estimateTitle'
import { formatRuDate } from '@/shared/lib/dates'
import { NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { useDismiss } from '@/shared/hooks/useDismiss'
import { useFocusTrap } from '@/shared/hooks/useFocusTrap'
import { CloseIcon, MenuIcon, PlusIcon, TrashIcon } from '@/shared/components/icons'
import '@/shared/styles/list-page.css'
import './EstimatesSidebar.css'

type Props = {
  title: string
  estimates: GoodsEstimateSummary[]
  selectedId: number | null
  // docked — список стоит слева открытым (на странице больше ничего нет), иначе — узкая полоса.
  docked: boolean
  loading: boolean
  nameOf: (estimate: GoodsEstimateSummary) => string
  hrefOf: (id: number) => string
  onCreate: () => void
  onRemove: (estimate: GoodsEstimateSummary) => void
}

// Список смет. Смета открыта (или начальный экран новой) — слева узкая полоса («Сметы», «+»), а список
// выезжает поверх и остаётся открытым при выборе сметы; закрывается кликом мимо или Esc. Иначе (docked)
// список стоит слева открытым: больше на странице ничего нет.
export function EstimatesSidebar({ title, estimates, selectedId, docked, loading, nameOf, hrefOf, onCreate, onRemove }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const railRef = useRef<HTMLElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const needle = query.trim().toLowerCase()
  const visible = needle ? estimates.filter((estimate) => [nameOf(estimate), estimate.client, estimate.ownerName, formatRuDate(estimate.assessmentDate)].join(' ').toLowerCase().includes(needle)) : estimates

  // Щелчок в окне поверх списка (подтверждение удаления сметы) список не закрывает.
  useDismiss([railRef], () => setOpen(false), open)
  // Выехавший список лежит поверх сметы на любой ширине — фокус внутри него, пока открыт.
  useFocusTrap(panelRef, open)

  const list = <>
    <div className="es-head">
      <h2>{title}{estimates.length > 0 && <span className="count">{estimates.length}</span>}</h2>
      {!docked && <button type="button" className="icon-button ghost" onClick={() => setOpen(false)} data-tooltip="Закрыть список (Esc)" aria-label="Закрыть список смет"><CloseIcon /></button>}
    </div>
    <div className="es-tools">
      <button type="button" className="secondary es-create" onClick={() => { setOpen(false); onCreate() }}>
        <PlusIcon />
        Новая смета
      </button>
      {estimates.length > 5 && <SearchField value={query} onChange={setQuery} placeholder="Название, клиент, дата" label="Поиск сметы" autoFocus={!docked} />}
    </div>
    {loading ? <p className="dir-empty es-note">Загружаем…</p>
      : estimates.length === 0 ? <p className="dir-empty es-note">Смет пока нет. Создайте первую.</p>
      : visible.length === 0 ? <p className="dir-empty es-note">{NOTHING_FOUND}</p>
      : <nav className="es-list" aria-label="Список смет">
        {visible.map((estimate) => {
          const name = nameOf(estimate)
          const date = formatRuDate(estimate.assessmentDate)
          const calculated = estimate.status === 'Рассчитано'
          return <div className={estimate.id === selectedId ? 'es-item active' : 'es-item'} key={estimate.id}>
            <Link href={hrefOf(estimate.id)} aria-current={estimate.id === selectedId ? 'page' : undefined} title={name}>
              <span className="es-item-top">
                <strong>{name}</strong>
                <span className={calculated ? 'status-dot ok es-status' : 'status-dot es-status'}>{estimate.status}</span>
              </span>
              <span className="es-item-sub">
                <span className={estimate.client.trim() ? undefined : 'es-none'}>{estimateSubtitle(estimate)}{estimate.ownerName && <em className="es-owner" title="Сотрудник, создавший смету"> · {estimate.ownerName}</em>}</span>
                {/* Дата уже в своём названии («Поставка · 21.10.2026») — второй раз не пишем. */}
                {!name.includes(date) && <span><time dateTime={estimate.assessmentDate.slice(0, 10)}>{date}</time></span>}
              </span>
            </Link>
            <button type="button" className="icon-button ghost sm danger es-remove" onClick={() => onRemove(estimate)} data-tooltip="Удалить смету" aria-label={`Удалить смету ${name}`}><TrashIcon size={14} /></button>
          </div>
        })}
      </nav>}
  </>

  if (docked) return <aside className="es-sidebar" aria-label={title}>{list}</aside>

  return <aside className={open ? 'es-sidebar es-rail open' : 'es-sidebar es-rail'} aria-label={title} ref={railRef}>
    <button type="button" className="es-rail-button" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? 'Закрыть список смет' : 'Открыть список смет'}>
      <MenuIcon size={20} />
      <span>Сметы</span>
      {estimates.length > 0 && <b>{estimates.length}</b>}
    </button>
    <button type="button" className="icon-button" onClick={onCreate} data-tooltip="Новая смета" aria-label="Новая смета"><PlusIcon /></button>
    {open && <div className="es-panel" ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}>{list}</div>}
  </aside>
}
