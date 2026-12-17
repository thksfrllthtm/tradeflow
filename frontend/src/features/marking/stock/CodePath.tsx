import { CheckIcon } from '@/shared/components/icons'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { CodeCounts } from './stockModel'

// Путь кодов из трёх остановок: на складе → ждут приёмки → у карго. Кружок — цвет остановки (у карго — с галочкой),
// пустая — полый кружок; между остановками — линия. Сетка столбцов одна у итогов и у строк файлов (Stock.css).
// Ключи остановок (цвет и число) одни у обеих сторон склада, подписи — свои; head — шапка столбца пути в таблице файла.
type Stop = keyof CodeCounts
export type Stops = readonly { key: Stop; title: string; short: string; caption: string; head: string }[]

export const CLIENT_STOPS: Stops = [
  { key: 'stock', title: 'На складе', short: 'на складе', caption: 'можно отправить', head: 'На складе' },
  { key: 'sent', title: 'Ждут приёмки', short: 'ждут', caption: 'логистика ещё не ответила', head: 'Ждут' },
  { key: 'accepted', title: 'У логистики', short: 'у логистики', caption: 'приняты', head: 'У логистики' },
]

// Склад карго: у карго → ждут приёмки импортёром → у импортёра.
export const CARGO_STOPS: Stops = [
  { key: 'stock', title: 'У логистики', short: 'у логистики', caption: 'можно отправить', head: 'У логистики' },
  { key: 'sent', title: 'Ждут приёмки', short: 'ждут', caption: 'импортёр ещё не ответил', head: 'Ждут' },
  { key: 'accepted', title: 'У импортёра', short: 'у импортёра', caption: 'приняты', head: 'У импортёра' },
]

// Импортёр: у импортёра → в обороте → передано клиенту. Цвет — у остановки, с которой работает страница (stock):
// «Ввод в оборот» — коды у импортёра, «Передача клиенту» — коды в обороте (stockSide раскладывает строки так же).
const HANDED = { key: 'accepted', title: 'Передано клиенту', short: 'передано', caption: 'у клиента', head: 'Передано' } as const
export const CIRCULATE_STOPS: Stops = [
  { key: 'stock', title: 'У импортёра', short: 'у импортёра', caption: 'можно ввести в оборот', head: 'У импортёра' },
  { key: 'sent', title: 'В обороте', short: 'в обороте', caption: 'введены', head: 'В обороте' },
  HANDED,
]
export const HANDOVER_STOPS: Stops = [
  { key: 'sent', title: 'У импортёра', short: 'у импортёра', caption: 'не в обороте', head: 'У импортёра' },
  { key: 'stock', title: 'В обороте', short: 'в обороте', caption: 'можно передать', head: 'В обороте' },
  HANDED,
]

function StopDot({ stop, empty }: { stop: Stop; empty?: boolean }) {
  return <span className={empty ? 'stk-dot empty' : `stk-dot ${stop}`} aria-hidden="true">{!empty && stop === 'accepted' && <CheckIcon size={10} />}</span>
}

// Варианты: total — итоги над списком файлов: название остановки сверху, крупное число, пояснение снизу, пустая — серый 0;
// без варианта — строка файла на «Складе»: «240 на складе»; head — то же крупно, в шапке страницы файла; cell — ячейка
// строки файла: только число (подпись — в шапке столбца и для диктора). Кроме total, пустая остановка — полый кружок
// без числа (число — только для диктора). stops — подписи стороны склада, без них — клиента.
export function CodePath({ counts, variant, stops = CLIENT_STOPS }: { counts: CodeCounts; variant?: 'total' | 'head' | 'cell'; stops?: Stops }) {
  return <div className={variant ? `stk-path ${variant}` : 'stk-path'}>
    {stops.map((stop, index) => {
      const count = counts[stop.key]
      const line = index < stops.length - 1 && <span className="stk-line" aria-hidden="true" />
      if (variant === 'total') return <div key={stop.key} className="stk-stop">
        <span className="stk-stop-title">{stop.title}</span>
        <span className="stk-stop-track">
          <StopDot stop={stop.key} empty={count === 0} />
          <b className={count === 0 ? 'stk-total-num zero' : 'stk-total-num'}>{formatRuNumber(count)}</b>
          {line}
        </span>
        <span className="stk-stop-caption">{stop.caption}</span>
      </div>
      return <div key={stop.key} className="stk-stop stk-stop-track">
        <StopDot stop={stop.key} empty={count === 0} />
        {count === 0 ? <span className="sr-only">0 {stop.short}</span>
          : variant === 'cell' ? <span className="stk-stop-count"><b>{formatRuNumber(count)}</b><span className="sr-only"> {stop.short}</span></span>
          : <span className="stk-stop-count"><b>{formatRuNumber(count)}</b> {stop.short}</span>}
        {line}
      </div>
    })}
  </div>
}

// Пояснение трёх остановок для пустого склада: полые кружки и «На складе: коды готовы, можно отправить».
export function CodePathLegend() {
  const texts = ['коды готовы, можно отправить', 'логистика ещё не ответила', 'коды приняты']
  return <ol className="stk-path stk-legend">
    {CLIENT_STOPS.map((stop, index) => <li key={stop.key} className="stk-stop">
      <span className="stk-stop-track">
        <StopDot stop={stop.key} empty />
        {index < CLIENT_STOPS.length - 1 && <span className="stk-line" aria-hidden="true" />}
      </span>
      <span className="stk-legend-text"><b>{stop.title}:</b> {texts[index]}</span>
    </li>)}
  </ol>
}
