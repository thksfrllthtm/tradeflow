import { CheckIcon } from '@/shared/components/icons'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import './MarkingPath.css'

export type PathStop = 'ahead' | 'current' | 'done'
export type PathItem = { key: string; kind: 'site' | 'rule'; tip: string; current: boolean }

// Больше стольких решений — вместо прямоугольников полоса прогресса.
const MAX_BOXES = 30

const stopText: Record<PathStop, string> = { ahead: 'впереди', current: 'текущий шаг', done: 'пройдено' }

// Остановка пути: кружок с номером (пройдена — галочка) и подпись. Без onClick — не кнопка: aria-label у span без
// роли может не озвучиться, поэтому состояние — скрытым текстом (.sr-only).
function Stop({ n, label, state, disabled, onClick }: { n: number; label: string; state: PathStop; disabled?: boolean; onClick?: () => void }) {
  const dot = <span className="mk-path-dot" aria-hidden="true">{state === 'done' ? <CheckIcon size={14} /> : n}</span>
  const cls = `mk-path-stop ${state}`
  return onClick
    ? <button type="button" className={cls} aria-label={`${label} — ${stopText[state]}`} disabled={disabled} onClick={onClick}>
      {dot}<span className="mk-path-label">{label}</span></button>
    : <span className={cls}>{dot}<span className="mk-path-label">{label}</span><span className="sr-only"> — {stopText[state]}</span></span>
}

// Линия после остановки: зелёная, если остановка пройдена.
const Line = ({ done }: { done: boolean }) => <span className={done ? 'mk-path-line done' : 'mk-path-line'} aria-hidden="true" />

// Путь файла в шапке: «Вопросы» → «Проверка» → «На сайт»; после «Вопросов» — решения прямоугольниками.
// disabled — идёт разбор листа или оценка по фото (таблицы нет): остановки и прямоугольники не нажимаются.
export function MarkingPath({ asks, check, site, checkNote, solved, items, note, disabled, onAsks, onCheck, onItem }: {
  asks: PathStop; check: PathStop; site: PathStop
  checkNote: string
  solved: number
  items: PathItem[]
  note: string
  disabled?: boolean
  onAsks: () => void
  onCheck: () => void
  onItem: (key: string) => void
}) {
  const total = solved + items.length
  const item = (it: PathItem) => <button key={it.key} type="button" className={`mk-path-box mk-path-${it.kind}`} aria-label={it.tip} data-tip={it.tip}
    aria-current={it.current || undefined} disabled={disabled} onClick={() => onItem(it.key)} />
  return <nav className="mk-path" aria-label="Путь файла">
    <Stop n={1} label="Вопросы" state={asks} disabled={disabled} onClick={onAsks} />
    {total > 0 && <div className="mk-path-dec" role="group" aria-label={`Решения: ${solved} из ${total} решено`}>
      {total > MAX_BOXES
        ? <ProgressBar value={solved} max={total} label="Решено" />
        : <>
          {Array.from({ length: solved }, (_, i) => <span key={`s${i}`} className="mk-path-box mk-path-solved" aria-hidden="true" />)}
          {items.filter(it => it.kind === 'site').map(item)}
          {items.filter(it => it.kind === 'rule').map(item)}
        </>}
    </div>}
    {note && <span className="mk-path-note" data-tip={note}>{note}</span>}
    <Line done={asks === 'done'} />
    <Stop n={2} label="Проверка" state={check} disabled={disabled} onClick={onCheck} />
    {checkNote && <span className="mk-path-note mk-path-checknote" data-tip={checkNote}>{checkNote}</span>}
    <Line done={check === 'done'} />
    <Stop n={3} label="На сайт" state={site} />
  </nav>
}
