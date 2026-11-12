import { CSSProperties, useEffect, useRef, useState } from 'react'
import { CheckIcon, ChevronRightIcon, SearchIcon } from '@/shared/components/icons'
import { errorMessage } from '@/shared/lib/errorMessage'
import { candidateNote, candidateScore } from './nct'
import { NctRow, nctApi } from './nctApi'

const popHeight = 380
const searchWidth = 400

// Выбор ОКТРУ в ячейке: список кандидатов (как обычный выпадающий список сайта), а «Другой код…» раскрывает
// рядом поиск по всему справочнику — список при этом остаётся открытым. Выбор подтверждает ОКТРУ.
export function OktruPicker({ row, disabled, remark, onChoose }: { row: NctRow; disabled: boolean; remark?: string; onChoose: (code: string) => void }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [searching, setSearching] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const chosen = row.oktruCandidates.find((item) => item.code === row.fields.oktru)
  const label = chosen ? withScore(chosen.name, candidateScore(chosen)) : row.oktruName || row.fields.oktru || 'Не найден — выберите'

  const close = () => { setAnchor(null); setSearching(false) }
  const choose = (code: string) => { close(); onChoose(code) }

  useEffect(() => {
    if (!anchor) return
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!pop.current?.contains(target) && !button.current?.contains(target)) close()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { close(); button.current?.focus() } }
    document.addEventListener('mousedown', outside)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor])

  // Под ячейкой, если там помещается или места больше, чем над ней (до шапки сайта). Поиск — всегда справа от
  // списка; если вместе они не помещаются в окно, оба сдвигаются влево.
  let place: CSSProperties = {}
  let maxHeight = popHeight
  if (anchor) {
    const headerBottom = (document.querySelector('.app-header')?.getBoundingClientRect().bottom ?? 0) + 8
    const spaceBelow = window.innerHeight - anchor.bottom - 12
    const spaceAbove = anchor.top - headerBottom - 4
    const below = spaceBelow >= popHeight || spaceBelow >= spaceAbove
    const width = anchor.width + (searching ? 6 + searchWidth : 0)
    maxHeight = Math.min(popHeight, below ? spaceBelow : spaceAbove)
    place = {
      ...(below ? { top: anchor.bottom + 4 } : { bottom: window.innerHeight - anchor.top + 4 }),
      left: Math.max(8, Math.min(anchor.left, window.innerWidth - 8 - width)),
    }
  }

  return <>
    <button ref={button} type="button" className={remark ? 'nct-cell nct-picker remark' : 'nct-cell nct-picker'} disabled={disabled}
      aria-haspopup="listbox" aria-expanded={Boolean(anchor)} aria-label={`ОКТРУ, строка ${row.sourceRow}`}
      title={remark ? `Замечание НКТ: ${remark}` : chosen ? `${chosen.code} · ${candidateNote(chosen)}` : row.fields.oktru}
      onClick={() => anchor ? close() : setAnchor(button.current!.getBoundingClientRect())}>
      <span>{label}</span>
    </button>
    {anchor && <div ref={pop} className="nct-picker-pop" style={place}>
      <div className="nct-picker-menu" role="listbox" aria-label="Кандидаты ОКТРУ" style={{ width: anchor.width, maxHeight }}>
        {row.oktruCandidates.map((item) => <button key={item.code} type="button" role="option" aria-selected={item.code === row.fields.oktru}
          className={item.code === row.fields.oktru ? 'active' : undefined} title={`${item.code} · ${candidateNote(item)}`} onClick={() => choose(item.code)}>
          {/* Процент не отрывается от последнего слова при переносе длинного названия. */}
          <span>{item.name}{candidateScore(item) !== undefined && <span className="nct-pct">&nbsp;·&nbsp;{item.confidence}%</span>}</span>
          {item.code === row.fields.oktru && <CheckIcon />}
        </button>)}
        {row.fields.oktru && !chosen && <button type="button" role="option" aria-selected className="active" onClick={close}>
          <span>{row.oktruName || row.fields.oktru}</span><CheckIcon />
        </button>}
        <button type="button" className={searching ? 'other open' : 'other'} aria-expanded={searching} onClick={() => setSearching((open) => !open)}>
          <span>Другой код…</span><ChevronRightIcon />
        </button>
      </div>
      {searching && <SearchPanel current={row.fields.oktru} maxHeight={maxHeight} onChoose={choose} />}
    </div>}
  </>
}

const withScore = (name: string, score?: number) => score !== undefined ? `${name} · ${score}%` : name

// Поиск по всему справочнику: название — от трёх букв, код — с первых цифр. Enter выбирает первый найденный.
function SearchPanel({ current, maxHeight, onChoose }: { current: string; maxHeight: number; onChoose: (code: string) => void }) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<{ code: string; name: string }[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const q = query.trim()
  const enough = /^\d/.test(q) ? q.length >= 2 : q.length >= 3

  useEffect(() => {
    if (!enough) { setItems([]); return }
    let active = true
    const timer = window.setTimeout(() => {
      setLoading(true); setError('')
      nctApi.searchOktru(q)
        .then((list) => { if (active) setItems(list) })
        .catch((reason) => { if (active) setError(errorMessage(reason)) })
        .finally(() => { if (active) setLoading(false) })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [q, enough])

  const status = error || (!enough ? 'Введите название (от 3 букв) или начало кода' : loading ? 'Ищу…' : items.length === 0 ? 'Ничего не нашлось — попробуйте другое слово' : '')

  return <div className="nct-oktru-search" role="dialog" aria-label="Поиск по справочнику ОКТРУ" style={{ maxHeight }}>
    <label className="dir-search">
      <SearchIcon />
      <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название или код ОКТРУ" aria-label="Поиск ОКТРУ"
        onKeyDown={(event) => { if (event.key === 'Enter' && items[0]) onChoose(items[0].code) }} />
    </label>
    {status ? <p className={error ? 'nct-oktru-status nct-error-text' : 'nct-oktru-status'}>{status}</p>
      : <ul role="listbox" aria-label="Найденные категории">{items.map((item) => <li key={item.code}>
        <button type="button" role="option" aria-selected={item.code === current} className={item.code === current ? 'active' : undefined} onClick={() => onChoose(item.code)}>
          <span>{item.name}</span><code>{item.code}</code>
        </button>
      </li>)}</ul>}
  </div>
}
