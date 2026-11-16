import { KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { NctUnit } from './nctApi'

// Китай — всегда первым: почти все инвойсы оттуда.
const PINNED = 'CN'

// countryLabel — название страны для показа: в справочнике НКТ они заглавными («АНТИГУА И БАРБУДА») — показываем
// с заглавной у каждого слова, союзы и предлоги строчными («Антигуа и Барбуда», «Гвинея-Бисау»). Сохраняется
// написание справочника.
const small = new Set(['и', 'о', 'де', 'да', 'ла'])
export function countryLabel(name: string) {
  if (name !== name.toUpperCase()) return name
  return name.toLowerCase().replace(/\p{L}+/gu, (word, offset) => offset > 0 && small.has(word) ? word : word[0].toUpperCase() + word.slice(1))
}

// Страны справочника НКТ для выбора: Китай первым, остальные по алфавиту; поиск — по названию (любая часть) или
// по коду с начала.
export function countryOptions(countries: NctUnit[], query: string) {
  const q = query.trim().toLowerCase()
  const found = q ? countries.filter((item) => item.name.toLowerCase().includes(q) || item.code.toLowerCase().startsWith(q)) : countries
  // Китай, затем — название начинается с запроса или код совпал, затем — запрос внутри названия.
  const rank = (item: NctUnit) => item.code === PINNED ? 0 : !q || item.name.toLowerCase().startsWith(q) || item.code.toLowerCase().startsWith(q) ? 1 : 2
  return found.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map(({ item }) => item)
}

// Поиск и список стран: стрелки и Enter выбирают, Esc закрывает.
export function CountryList({ countries, current, caption, onChoose, onClose }: {
  countries: NctUnit[]; current: string; caption?: string; onChoose: (name: string) => void; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const items = countryOptions(countries, query)

  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }) }, [active])

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(i + 1, items.length - 1)) }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    if (event.key === 'Enter' && items[active]) { event.preventDefault(); onChoose(items[active].name) }
    // Esc поля поиска до общего стека не доходит (SearchField гасит его) — закрываем сами.
    if (event.key === 'Escape') onClose()
  }

  return <div className="nct-country">
    {caption && <p className="menu-label">{caption}</p>}
    <SearchField autoFocus value={query} placeholder="Страна или код" label="Поиск страны" onKeyDown={onKey}
      onChange={(value) => { setQuery(value); setActive(0) }} />
    {countries.length === 0 ? <p className="nct-country-empty">Справочник стран не загружен — «Справочники и настройки» на странице партий</p>
      : items.length === 0 ? <p className="nct-country-empty">Не нашлось — попробуйте другое слово или код</p>
      : <ul ref={list} role="listbox" aria-label="Страны">{items.map((item, index) => <li key={item.code}>
        <button type="button" role="option" aria-selected={index === active}
          className={item.name.toLowerCase() === current.toLowerCase() ? 'menu-item active' : 'menu-item'} onMouseEnter={() => setActive(index)} onClick={() => onChoose(item.name)}>
          <span>{countryLabel(item.name)}</span><code>{item.code}</code>
        </button>
      </li>)}</ul>}
  </div>
}

// Ячейка «Страна» строки партии: значение кнопкой, по щелчку — поиск и список.
export function CountryPicker({ value, countries, label, disabled, remark, onChoose }: {
  value: string; countries: NctUnit[]; label: string; disabled: boolean; remark?: string; onChoose: (name: string) => void
}) {
  const picker = usePopover()
  return <>
    <button ref={picker.anchor} type="button" className={remark ? 'nct-cell nct-picker remark' : 'nct-cell nct-picker'} disabled={disabled}
      aria-haspopup="listbox" aria-expanded={picker.open} aria-label={label} title={remark ? `Замечание НКТ: ${remark}` : value}
      onClick={picker.toggle}>
      <span className={value ? undefined : 'nct-placeholder'}>{value ? countryLabel(value) : 'Выберите'}</span>
    </button>
    <Popover anchor={picker.anchor} open={picker.open} onClose={picker.close} width={300} className="nct-country-pop">
      <CountryList countries={countries} current={value} onClose={picker.close}
        onChoose={(name) => { picker.close(); if (name !== value) onChoose(name) }} />
    </Popover>
  </>
}
