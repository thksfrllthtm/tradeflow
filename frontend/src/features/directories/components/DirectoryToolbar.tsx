import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'

const statuses = [
  { value: 'all', label: 'Все' },
  { value: 'operator_verified', label: 'Проверены' },
  { value: 'needs_review', label: 'Требуют проверки' },
]

type Props = { query: string; placeholder: string; status: string; showArchived: boolean; count?: string; onQuery: (value: string) => void; onStatus: (value: string) => void; onShowArchived: (value: boolean) => void }

// Верхняя полоса карточки справочника (как в «Базе решений»): поиск во всю ширину, фильтр по статусу,
// показ архива и справа — сколько записей.
export function DirectoryToolbar({ query, placeholder, status, showArchived, count, onQuery, onStatus, onShowArchived }: Props) {
  return <div className="dir-filterbar">
    <SearchField value={query} onChange={onQuery} placeholder={placeholder} label="Поиск" autoFocus />
    <Segmented role="radiogroup" label="Статус проверки" value={status} onChange={onStatus} options={statuses} />
    <label className="dir-archive"><input type="checkbox" checked={showArchived} onChange={(event) => onShowArchived(event.target.checked)} />Показать архив</label>
    {count && <span className="dir-filter-count">{count}</span>}
  </div>
}
