import { ReactNode, useEffect } from 'react'
import { IconButton } from '@/shared/components/Button/Button'
import { ChevronDownIcon, ChevronRightIcon } from '@/shared/components/icons'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { useQueryParams } from '@/shared/router/router'
import { PathStep, PlaceRow, PlaceSegment, PlaceStep, daysText } from './markingList'
import { createdText } from './MarkingListPage'

// Общее у списков «Где товар» — заказов логиста (CargoOrders) и накладных импортёра (ImporterBills): полоса мест, заголовок
// группы, уголок раскрытия, «На этом шаге» и раскрытая строка.

// Набор без значения, если оно в нём было, иначе — с ним.
export function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

// Выбранное место из адреса (?place=), если в нём есть коды. Место опустело (последнее в нём сделали) или его нет — выбор
// снимается сам и из адреса, как плашка «Ваш ход» в «Маркировках». ready — список уже пришёл: до этого полоса пуста.
export function usePlace<P extends string>(strip: PlaceSegment<P>[], ready = true): P | undefined {
  const [params, setParams] = useQueryParams()
  const picked = strip.find((one) => one.place === params.get('place'))
  const place = picked && picked.codes > 0 ? picked.place : undefined
  const stale = ready && picked !== undefined && place === undefined
  useEffect(() => { if (stale) setParams({ place: '' }) }, [stale])
  return place
}

// Полоса мест: нажатие выбирает место, повторное — снимает выбор (пусто); место без кодов не выбирается.
export function PlaceStrip<P extends string>({ strip, place, onPick }: { strip: PlaceSegment<P>[]; place?: P; onPick: (place: P | '') => void }) {
  return <div className="mkl-places" role="group" aria-label="Где товар">
    {strip.map((one, index) => <button key={one.place} type="button" className={one.mine ? 'mkl-place mine' : 'mkl-place'} aria-pressed={one.place === place}
      onClick={() => { if (one.place === place || one.codes > 0) onPick(one.place === place ? '' : one.place) }}>
      <span className="mkl-place-text">
        <span className="mkl-place-title">{one.title}</span>
        <span className="mkl-place-codes"><b>{formatRuNumber(one.codes)}</b> {one.unit}</span>
        <span className={one.tone ? `mkl-place-sub ${one.tone}` : 'mkl-place-sub'}>{one.sub}</span>
      </span>
      {index < strip.length - 1 && <ChevronRightIcon />}
    </button>)}
  </div>
}

// fixed — группы раскрыты поиском или выбранным местом, сворачивать нечего: кнопка — просто заголовок. warn — ход зрителя.
export function GroupHead({ colSpan, title, count, open, fixed, warn, onToggle }: { colSpan: number; title: string; count: number; open: boolean; fixed: boolean; warn: boolean; onToggle: () => void }) {
  return <tr className="mkl-group"><td colSpan={colSpan}>
    <button type="button" aria-expanded={open} disabled={fixed} onClick={onToggle}>
      {!fixed && (open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />)}{title}
    </button>
    <span className={warn ? 'count warn' : 'count'}>{count}</span>
  </td></tr>
}

// Уголок раскрытия: щелчок по нему и рядом с ним строку не открывает. Подсказка короче подписи: у левого края экрана длинная
// не помещается.
export function OpenCell({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return <td className="mkl-open-col" onClick={(event) => event.stopPropagation()}>
    <IconButton size="sm" tone="ghost" label={label} tooltip={open ? 'Свернуть' : 'Раскрыть'} aria-expanded={open} onClick={onToggle}>
      {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
    </IconButton>
  </td>
}

export function StepCell({ step }: { step: PlaceStep }) {
  return <td className="mkl-step-col">
    {step.days !== null && <b className={step.slow ? 'mkl-days slow' : 'mkl-days'}>{daysText(step.days)}</b>}
    <span className={step.tone ? `mkl-step-note ${step.tone}` : 'mkl-step-note'}>{step.note}</span>
  </td>
}

// Раскрытая строка: путь (title — его подпись) и строки (label — подпись таблицы) — где коды каждой сейчас и с какого числа.
// link — ссылка справа, boxes — есть столбец «Коробка».
export function PlaceDetails({ title, path, rows, link, label, boxes = false, now }: { title: string; path: PathStep[]; rows: PlaceRow[]; link: ReactNode; label: string; boxes?: boolean; now: Date }) {
  return <>
    <div className="mkl-path">
      <b>{title}</b>
      <ol aria-label={title}>
        {path.map((step, index) => <li key={step.label}>
          {index > 0 && <ChevronRightIcon size={12} />}
          <span className={step.tone ? `chip ${step.tone}` : 'chip'}>{step.label}{step.at && <time dateTime={step.at}>{createdText(step.at, now)}</time>}</span>
        </li>)}
      </ol>
      {link}
    </div>
    <div className="mkl-lines">
      <table aria-label={label}>
        <thead><tr>
          <th className="mkl-line-num">№</th>
          <th className="mkl-line-article">Артикул</th>
          <th>Товар</th>
          {boxes && <th className="mkl-line-box">Коробка</th>}
          <th className="mkl-line-codes">Кодов</th>
          <th className="mkl-line-where">Где сейчас</th>
          <th className="mkl-line-since">С какого числа</th>
        </tr></thead>
        <tbody>
          {/* В накладной — строки разных заказов: номер строки файла повторяется, ключ — место в таблице. */}
          {rows.map((row, index) => <tr key={index}>
            <td className="mkl-line-num">{index + 1}</td>
            <td className="mkl-line-article">{row.article || <span className="dir-none">—</span>}</td>
            <td>{row.name || <span className="dir-none">—</span>}{row.sizes && <span className="mkl-sub">{row.sizes}</span>}</td>
            {boxes && <td className="mkl-line-box">{row.boxCode || <span className="dir-none">—</span>}</td>}
            <td className="mkl-line-codes">{formatRuNumber(row.codes)}</td>
            <td className="mkl-line-where">
              {row.parts.length === 0 ? <span className="dir-none">—</span> : row.parts.map((part) => <div key={part.label}>
                <span className={`badge ${part.tone}`}>{part.label}{row.parts.length > 1 && `: ${formatRuNumber(part.count)}`}</span>
                {part.note && <span className={part.tone === 'error' ? 'mkl-step-note error' : 'mkl-step-note'}>{part.note}</span>}
              </div>)}
            </td>
            <td className="mkl-line-since">{row.since ? createdText(row.since, now) : <span className="dir-none">—</span>}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </>
}
