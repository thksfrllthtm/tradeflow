import { KeyboardEvent, useRef, useState } from 'react'
import { ReferenceSummary } from '@/features/goods/agent/agentApi'
import { IconButton } from '@/shared/components/Button/Button'
import { CameraIcon, CloseIcon, DocumentIcon, PersonIcon, SearchIcon, ShieldIcon } from '@/shared/components/icons'
import { useEscape } from '@/shared/hooks/useEscape'
import { useFocusTrap } from '@/shared/hooks/useFocusTrap'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { formatCode } from '@/shared/tnved/codes'
import { authorName } from './chatSession'

// Строка под вопросом в истории: что с ним сейчас, затем код.
function historyState(item: ReferenceSummary) {
  if (item.status === 'running' || item.status === 'searching') return <b className="rc-state busy">{item.kind === 'trademarks' ? 'проверяет…' : 'ищет…'}</b>
  if (item.status === 'waiting') return <b className="rc-state warn">ждёт ответа</b>
  if (item.status === 'error' || item.status === 'cancelled') return <b className="rc-state warn">не завершён</b>
  if (item.kind === 'trademarks') return item.trademarkHits ? `ТРОИС: найдено ${item.trademarkHits}` : 'ТРОИС: нет в реестре'
  return item.bestCode ? <code>{formatCode(item.bestCode)}</code> : 'код не найден'
}

const kindLabels: Record<ReferenceSummary['kind'], string> = { chat: 'Чат', trademarks: 'Проверка ТРОИС', documents: 'Документы для ввоза' }

// Значки вида вопроса: чат — поиск кода (как в заголовке чата), документы — лист, ТРОИС — щит.
function KindIcon({ kind, label }: { kind: ReferenceSummary['kind']; label: string }) {
  const props = { className: `rc-kind ${kind}`, size: 14, role: 'img', 'aria-label': label, 'aria-hidden': undefined }
  if (kind === 'chat') return <SearchIcon {...props} />
  if (kind === 'documents') return <DocumentIcon {...props} />
  return <ShieldIcon {...props} />
}

type HistoryListProps = { history: ReferenceSummary[]; open: boolean; activeId?: number; onOpen: (id: number) => void; onRemove: (id: number) => void; onClose: () => void }

// Прошлые вопросы сотрудника. Одна остановка Tab: по вопросам — стрелками (roving tabindex).
// До 900px (порог в ReferenceChat.css) история — поповер поверх чата: тогда это окно — Esc закрывает, Tab по кругу
// внутри, aria-modal. Шире — колонка рядом с чатом, фокус не запирается.
export function HistoryList({ history, open, activeId, onOpen, onRemove, onClose }: HistoryListProps) {
  const overlay = useMediaQuery('(max-width: 900px)') && open
  const panelRef = useRef<HTMLElement>(null)
  useEscape(onClose, overlay)
  useFocusTrap(panelRef, overlay)
  const [historyFocus, setHistoryFocus] = useState(0)
  const historyRef = useRef<HTMLUListElement>(null)
  const rovingIndex = Math.min(historyFocus, Math.max(0, history.length - 1))

  function onHistoryKey(event: KeyboardEvent<HTMLButtonElement>, index: number, id: number) {
    const last = history.length - 1
    const next = event.key === 'ArrowDown' ? Math.min(last, index + 1) : event.key === 'ArrowUp' ? Math.max(0, index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1
    if (next >= 0) {
      event.preventDefault()
      setHistoryFocus(next)
      historyRef.current?.querySelectorAll<HTMLButtonElement>('.rc-history-open')[next]?.focus()
    } else if (event.key === 'Delete') {
      event.preventDefault()
      onRemove(id)
    }
  }

  return <aside ref={panelRef} className={open ? 'rc-history open' : 'rc-history'} aria-label="Прошлые вопросы"
    role={overlay ? 'dialog' : undefined} aria-modal={overlay ? 'true' : undefined} tabIndex={overlay ? -1 : undefined}>
    <p className="rc-history-title">История вопросов</p>
    {history.length === 0 ? <p className="rc-history-empty">Здесь появятся ваши вопросы.</p>
      : <>
        <p id="rc-history-help" className="rc-sr">Стрелки вверх и вниз — по вопросам, Enter — открыть, Delete — удалить</p>
        <ul ref={historyRef}>{history.map((item, index) => <li key={item.id} className={[activeId === item.id && 'active', item.shared && 'shared'].filter(Boolean).join(' ') || undefined}>
          <button type="button" className="rc-history-open" tabIndex={index === rovingIndex ? 0 : -1} onFocus={() => setHistoryFocus(index)} onKeyDown={(event) => onHistoryKey(event, index, item.id)} onClick={() => onOpen(item.id)} title={item.title} aria-describedby="rc-history-help" aria-current={activeId === item.id ? 'true' : undefined} aria-keyshortcuts="Delete">
            <span className="rc-history-name"><KindIcon kind={item.kind} label={kindLabels[item.kind]} />{item.hasPhoto && <CameraIcon className="rc-history-photo" size={14} role="img" aria-label="с фото" aria-hidden={undefined} />}{item.title}</span>
            {item.shared && <span className="badge info rc-history-from"><PersonIcon size={14} />Чат {authorName(item.sharedBy)}</span>}
            <small>{historyState(item)} ·<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</time></small>
          </button>
          <IconButton size="sm" tone="ghost" className="rc-history-remove" tabIndex={-1} onClick={() => onRemove(item.id)} label={`Удалить вопрос «${item.title}»`} title="Удалить (Delete)"><CloseIcon size={14} /></IconButton>
        </li>)}</ul>
      </>}
  </aside>
}
