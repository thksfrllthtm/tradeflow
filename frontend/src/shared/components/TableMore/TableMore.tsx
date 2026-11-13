import { Button } from '@/shared/components/Button/Button'
import { formatDisplayNumber } from '@/shared/lib/formatDisplayNumber'

type Props = { shown: number; total: number; onMore?: () => void; loading?: boolean; className?: string }

// Подвал списка: «Показано X из Y» и вторичная «Показать ещё» (пока показано не всё).
export function TableMore({ shown, total, onMore, loading, className }: Props) {
  return <div className={className ? `table-more ${className}` : 'table-more'}>
    <span>Показано <b>{formatDisplayNumber(shown)}</b> из {formatDisplayNumber(total)}</span>
    {onMore && shown < total && <Button variant="secondary" onClick={onMore} loading={loading} loadingText="Загружаем…">Показать ещё</Button>}
  </div>
}
