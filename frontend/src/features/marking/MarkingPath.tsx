import { Fragment } from 'react'
import { CheckIcon, CloseIcon } from '@/shared/components/icons'
import './MarkingPath.css'

// rejected — путь на этой остановке оборвался (отклонённая накладная, BillPage).
export type PathStop = 'ahead' | 'current' | 'done' | 'rejected'

const stopText: Record<PathStop, string> = { ahead: 'впереди', current: 'текущий шаг', done: 'пройдено', rejected: 'не пройдено' }

// Остановка пути — плашка: кружок с номером (пройдена — галочка, отказ — крестик), подпись и под ней примечание note (видимый текст;
// у кнопки в имя не входит — имя задаёт aria-label). Без onClick — не кнопка: aria-label у span без роли может
// не озвучиться, поэтому состояние — скрытым текстом (.sr-only).
export function Stop({ n, label, state, note, disabled, onClick }: { n: number; label: string; state: PathStop; note?: string; disabled?: boolean; onClick?: () => void }) {
  const dot = <span className="mk-path-dot" aria-hidden="true">{state === 'done' ? <CheckIcon size={14} /> : state === 'rejected' ? <CloseIcon size={14} /> : n}</span>
  const text = <span className="mk-path-text"><span className="mk-path-label">{label}</span>
    {note && <span className="mk-path-note mk-path-checknote" data-tip={note}>{note}</span>}</span>
  const cls = `mk-path-stop ${state}`
  return onClick
    ? <button type="button" className={cls} aria-label={`${label} — ${stopText[state]}`} disabled={disabled} onClick={onClick}>{dot}{text}</button>
    : <span className={cls}>{dot}{text}<span className="sr-only"> — {stopText[state]}</span></span>
}

// Линия после остановки: зелёная, если остановка пройдена.
export const Line = ({ done }: { done: boolean }) => <span className={done ? 'mk-path-line done' : 'mk-path-line'} aria-hidden="true" />

// Путь файла в шапке: «Вопросы» → «Проверка» (checkNote — «N замечаний» внутри её плашки; замечаний нет — без подписи) → остановки
// stops (не кнопки, как и «Вопросы» без onAsks, «Проверка» без onCheck — делать там нечего; клиенту — «На модерацию», сотруднику — «Наименование» → «По правилу»).
// disabled — идёт разбор листа или оценка по фото (таблицы нет) либо ИИ ещё обрабатывает файл: остановки не нажимаются.
export function MarkingPath({ asks, check, stops, checkNote, disabled, onAsks, onCheck }: {
  asks: PathStop; check: PathStop
  stops: { title: string; stop: PathStop }[]
  checkNote: string
  disabled?: boolean
  onAsks?: () => void
  onCheck?: () => void
}) {
  return <nav className="mk-path" aria-label="Путь файла">
    <Stop n={1} label="Вопросы" state={asks} disabled={disabled} onClick={onAsks} />
    <Line done={asks === 'done'} />
    <Stop n={2} label="Проверка" state={check} note={checkNote} disabled={disabled} onClick={onCheck} />
    {stops.map((item, i) => <Fragment key={item.title}>
      <Line done={(i === 0 ? check : stops[i - 1].stop) === 'done'} />
      <Stop n={3 + i} label={item.title} state={item.stop} />
    </Fragment>)}
  </nav>
}
