import { ReactNode } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { RestoreIcon } from '@/shared/components/icons'
import { errorMessage } from '@/shared/lib/errorMessage'
import { createdText } from '../MarkingListPage'
import { Loaded } from './useLoaded'

// Общее у вкладок склада, поиска кода и удалённого заказа.

export const DASH = <span className="dir-none">—</span>

// «27.12»; прошлый год — с годом (как createdText).
export const dayText = (iso: string, now: Date) => createdText(iso, now).split(',')[0]

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={onRetry}>Повторить</Button>}>{errorMessage(error)}</Alert>
}

// Таблица того же вида, что список «Маркировок». widths — ширины столбцов в процентах; нет — по содержимому.
export function WarehouseTable({ label, head, widths, className, loading, children, foot }: { label: string; head: ReactNode; widths?: number[]; className?: string; loading?: boolean; children: ReactNode; foot?: ReactNode }) {
  return <section className="card mkl-card" aria-label={label}>
    <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
      <table className={`sheet dir-table tall mkl-table mkl-bills mkw-table${className ? ` ${className}` : ''}`} aria-label={label}>
        {widths && <colgroup>{widths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>}
        <thead><tr>{head}</tr></thead>
        {children}
      </table>
    </div>
    {foot && <div className="mkl-foot">{foot}</div>}
  </section>
}

// Вкладка: запрос упал — ошибка с «Повторить», ещё не ответил — «Загружаем…», иначе — таблица.
export function Tab<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  if (loaded.data !== null) return children(loaded.data)
  if (loaded.loading) return <p className="loading-text">Загружаем…</p>
  return <LoadError error={loaded.error} onRetry={loaded.reload} />
}

export function Facts({ items, className }: { items: [label: string, value: ReactNode][]; className: string }) {
  return <dl className={`mkw-facts ${className}`}>
    {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || DASH}</dd></div>)}
  </dl>
}
