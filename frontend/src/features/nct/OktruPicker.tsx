import { useEffect, useState } from 'react'
import { CheckIcon, ChevronRightIcon } from '@/shared/components/icons'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { errorMessage } from '@/shared/lib/errorMessage'
import { candidateNote, candidateScore } from './nct'
import { NctRow, nctApi } from './nctApi'

// Поиск справа от списка: 400px + промежуток 4px (рамка поиска — внутри ширины).
const searchExtra = 404

// Выбор ОКТРУ в ячейке: список кандидатов (как обычный выпадающий список сайта), а «Другой код…» раскрывает
// рядом поиск по всему справочнику — список при этом остаётся открытым. Выбор подтверждает ОКТРУ.
export function OktruPicker({ row, disabled, remark, onChoose }: { row: NctRow; disabled: boolean; remark?: string; onChoose: (code: string) => void }) {
  const picker = usePopover()
  // Ширина поповера, пока открыт поиск (список по ширине ячейки + поиск справа); 0 — поиск закрыт.
  const [wide, setWide] = useState(0)
  const searching = wide > 0
  const chosen = row.oktruCandidates.find((item) => item.code === row.fields.oktru)
  const label = chosen ? withScore(chosen.name, candidateScore(chosen)) : row.oktruName || row.fields.oktru || 'Не найден — выберите'

  const close = () => { picker.close(); setWide(0) }
  const choose = (code: string) => { close(); onChoose(code) }
  const toggleSearch = () => setWide((current) => current ? 0 : (picker.anchor.current?.getBoundingClientRect().width ?? 0) + searchExtra)

  return <>
    <button ref={picker.anchor} type="button" className={remark ? 'nct-cell nct-picker remark' : 'nct-cell nct-picker'} disabled={disabled}
      aria-haspopup="listbox" aria-expanded={picker.open} aria-label={`ОКТРУ, строка ${row.sourceRow}`}
      title={remark ? `Замечание НКТ: ${remark}` : chosen ? `${chosen.code} · ${candidateNote(chosen)}` : row.fields.oktru}
      onClick={() => picker.open ? close() : picker.setOpen(true)}>
      <span>{label}</span>
    </button>
    <Popover anchor={picker.anchor} open={picker.open} onClose={close} width={wide || 'anchor'} className="nct-oktru-pop">
      <div className="nct-oktru-list" role="listbox" aria-label="Кандидаты ОКТРУ">
        {row.oktruCandidates.map((item) => <button key={item.code} type="button" role="option" aria-selected={item.code === row.fields.oktru}
          className={item.code === row.fields.oktru ? 'menu-item active' : 'menu-item'} title={`${item.code} · ${candidateNote(item)}`} onClick={() => choose(item.code)}>
          {/* Процент не отрывается от последнего слова при переносе длинного названия. */}
          <span>{item.name}{candidateScore(item) !== undefined && <span className="nct-pct">&nbsp;·&nbsp;{item.confidence}%</span>}</span>
          {item.code === row.fields.oktru && <CheckIcon size={14} />}
        </button>)}
        {row.fields.oktru && !chosen && <button type="button" role="option" aria-selected className="menu-item active" onClick={close}>
          <span>{row.oktruName || row.fields.oktru}</span><CheckIcon size={14} />
        </button>}
        <button type="button" className="menu-item other" aria-expanded={searching} onClick={toggleSearch}>
          <span>Другой код…</span><ChevronRightIcon size={14} />
        </button>
      </div>
      {searching && <SearchPanel current={row.fields.oktru} onChoose={choose} onEscape={() => { close(); picker.anchor.current?.focus() }} />}
    </Popover>
  </>
}

const withScore = (name: string, score?: number) => score !== undefined ? `${name} · ${score}%` : name

// Поиск по всему справочнику: название — от трёх букв, код — с первых цифр. Enter выбирает первый найденный.
// Общий с проверкой ОКТРУ (OktruCheck): там он в своём поповере.
export function SearchPanel({ current, onChoose, onEscape }: { current: string; onChoose: (code: string) => void; onEscape: () => void }) {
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

  const status = error || (!enough ? 'Введите название (от 3 букв) или начало кода' : loading ? 'Ищу…' : items.length === 0 ? NOTHING_FOUND_SHORT : '')

  return <div className="nct-oktru-search" role="dialog" aria-label="Поиск по справочнику ОКТРУ">
    <SearchField autoFocus value={query} onChange={setQuery} placeholder="Название или код ОКТРУ" label="Поиск ОКТРУ"
      // Esc поля поиска до общего стека не доходит (SearchField гасит его) — закрываем сами.
      onKeyDown={(event) => { if (event.key === 'Enter' && items[0]) onChoose(items[0].code); if (event.key === 'Escape') onEscape() }} />
    {status ? <p className={error ? 'nct-oktru-status nct-error-text' : 'nct-oktru-status'}>{status}</p>
      : <ul role="listbox" aria-label="Найденные категории">{items.map((item) => <li key={item.code}>
        <button type="button" role="option" aria-selected={item.code === current} className={item.code === current ? 'menu-item active' : 'menu-item'} onClick={() => onChoose(item.code)}>
          <span>{item.name}</span><code>{item.code}</code>
        </button>
      </li>)}</ul>}
  </div>
}
