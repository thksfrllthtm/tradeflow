import { Fragment } from 'react'
import { CheckIcon } from '@/shared/components/icons'
import './MarkingPath.css'

export type PathStop = 'ahead' | 'current' | 'done'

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

// Путь файла в шапке: «Вопросы» → «Проверка» → остановки stops (не кнопки; клиенту — «На модерацию», сотруднику —
// «Наименование» → «По правилу»).
// disabled — идёт разбор листа или оценка по фото (таблицы нет): остановки не нажимаются.
export function MarkingPath({ asks, check, stops, checkNote, disabled, onAsks, onCheck }: {
  asks: PathStop; check: PathStop
  stops: { title: string; stop: PathStop }[]
  checkNote: string
  disabled?: boolean
  onAsks: () => void
  onCheck: () => void
}) {
  return <nav className="mk-path" aria-label="Путь файла">
    <Stop n={1} label="Вопросы" state={asks} disabled={disabled} onClick={onAsks} />
    <Line done={asks === 'done'} />
    <Stop n={2} label="Проверка" state={check} disabled={disabled} onClick={onCheck} />
    {checkNote && <span className="mk-path-note mk-path-checknote" data-tip={checkNote}>{checkNote}</span>}
    {stops.map((item, i) => <Fragment key={item.title}>
      <Line done={(i === 0 ? check : stops[i - 1].stop) === 'done'} />
      <Stop n={3 + i} label={item.title} state={item.stop} />
    </Fragment>)}
  </nav>
}
