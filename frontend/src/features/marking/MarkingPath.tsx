import { Fragment } from 'react'
import { CheckIcon } from '@/shared/components/icons'
import './MarkingPath.css'

export type PathStop = 'ahead' | 'current' | 'done'

const stopText: Record<PathStop, string> = { ahead: 'впереди', current: 'текущий шаг', done: 'пройдено' }

// Линия после остановки: зелёная, если остановка пройдена.
const Line = ({ done }: { done: boolean }) => <span className={done ? 'mk-path-line done' : 'mk-path-line'} aria-hidden="true" />

// Остановка пути заказа: note — вместо «шаг N из M» у названной остановки (например, «2 замечания», «0 из 3 строк»);
// с onClick — кнопка (делать там есть что), без него — не кнопка: aria-label у span без роли может не озвучиться, поэтому
// название и состояние — скрытым текстом (.sr-only).
export type PathItem = { title: string; stop: PathStop; note?: string; onClick?: () => void }

// Путь заказа в шапке — кружки остановок и после них название одной: текущей (нет её — первой непройденной) с note
// или «шаг N из M»; всё пройдено — doneText. Названия остальных остановок — в подсказке кружка и скрытым текстом.
// disabled — идёт разбор листа или оценка по фото (таблицы нет) либо ИИ ещё обрабатывает файл: остановки не нажимаются.
export function MarkingPath({ stops, doneText, disabled }: { stops: PathItem[]; doneText: string; disabled?: boolean }) {
  const current = stops.findIndex((item) => item.stop === 'current')
  const at = current >= 0 ? current : stops.findIndex((item) => item.stop !== 'done')
  return <nav className="mk-path" aria-label="Путь файла">
    {stops.map((item, i) => {
      const dot = <span className="mk-path-dot" aria-hidden="true">{item.stop === 'done' ? <CheckIcon size={14} /> : i + 1}</span>
      const name = `${item.title}${item.note ? `, ${item.note}` : ''} — ${stopText[item.stop]}`
      const cls = `mk-path-step ${item.stop}`, tip = item.note ? `${item.title} · ${item.note}` : item.title
      return <Fragment key={item.title}>
        {i > 0 && <Line done={stops[i - 1].stop === 'done'} />}
        {item.onClick
          ? <button type="button" className={cls} aria-label={name} data-tip={tip} disabled={disabled} onClick={item.onClick}>{dot}</button>
          : <span className={cls} data-tip={tip}>{dot}<span className="sr-only">{name}</span></span>}
      </Fragment>
    })}
    {/* Видимая подпись повторяет скрытый текст остановки — читалке не нужна. */}
    <span className={at < 0 ? 'mk-path-now done' : 'mk-path-now'} aria-hidden="true">
      {at < 0 ? doneText : <><b>{stops[at].title}</b> · {stops[at].note || `шаг ${at + 1} из ${stops.length}`}</>}
    </span>
  </nav>
}
