import { KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { EmptyState, NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, CloseIcon, SearchIcon } from '@/shared/components/icons'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { formatCode } from '@/shared/tnved/codes'
import { candidateNote, candidateScore, RowGroup, rowFilters, rowGroups, rowNumbers } from './nct'
import { NctRow, nctApi, OktruCandidate } from './nctApi'
import './OktruCheck.css'

// Действия делает родитель (запросы, вопрос перед отправкой, перечитывание партии); промис — чтобы шаги шли по очереди.
type Props = {
  rows: NctRow[]
  busy: boolean
  running: string
  // Подтвердить предложенный ОКТРУ (nctApi.confirmRows).
  confirm: (rowIds: number[], key?: string) => Promise<unknown> | void
  // Другой код для группы: по первой строке с подтверждением — сервер разнесёт его на такие же строки.
  choose: (row: NctRow, code: string, key?: string) => Promise<unknown> | void
  send: (rowIds: number[]) => Promise<unknown> | void
  onShowConfirmed: () => void
}

const checkTest = rowFilters.find((item) => item.value === 'check')!.test

// Варианты ОКТРУ группы (по первой строке): до трёх кандидатов; предложенный код, если его нет среди первых трёх, — первым.
export function oktruOptions(row: NctRow): OktruCandidate[] {
  const top = row.oktruCandidates.slice(0, 3)
  const code = row.fields.oktru
  if (!code || top.some((item) => item.code === code)) return top
  const own = row.oktruCandidates.find((item) => item.code === code)
    ?? { code, name: row.oktruName || code, confidence: 0, reason: '', source: 'search' as const }
  return [own, ...top.slice(0, 2)]
}

const proposedLabel = (item: OktruCandidate) => item.source === 'ai' ? 'предложено ИИ' : item.source === 'memory' ? 'выбирали раньше' : 'предложено'

// Русская часть наименования из инвойса (до «/китайский текст»).
const russianName = (name: string) => name.replace(/\s*\/[^/]*\p{Script=Han}[^/]*$/u, '').trim() || name

// Проверка ОКТРУ группами одинаковых товаров: три варианта радиокнопками, клавиши ↑↓ / 1–3 / Enter / Пробел.
export function OktruCheck({ rows, busy, running, confirm, choose, send, onShowConfirmed }: Props) {
  // Выбранный вариант по ключу группы; нет — предложенный (fields.oktru первой строки).
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [focusKey, setFocusKey] = useState('')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const refs = useRef(new Map<string, HTMLElement>())

  const check = rows.filter(checkTest)
  const groups = rowGroups(check)
  const current = groups.find((group) => group.key === focusKey) ?? groups[0]
  const proposed = check.filter((row) => row.fields.oktru)
  const confirmedCount = rows.filter((row) => row.oktruConfirmed).length
  const selected = groups.filter((group) => checked.has(group.key))
  const selectedRows = selected.reduce((sum, group) => sum + group.rows.length, 0)

  const choice = (group: RowGroup) => picked[group.key] ?? group.rows[0].fields.oktru
  const canApply = (group: RowGroup) => group.rows[0].oktruState !== 'pending' && choice(group) !== ''
  const pick = (key: string, code: string) => setPicked((value) => ({ ...value, [key]: code }))
  const toggle = (key: string) => setChecked((value) => { const next = new Set(value); if (next.has(key)) next.delete(key); else next.add(key); return next })

  // Предложенный вариант — подтверждение строк группы; другой — выбор кода по первой строке.
  const apply = (group: RowGroup, key: string) => {
    const head = group.rows[0], code = choice(group)
    return code === head.fields.oktru ? confirm(group.rows.filter((row) => row.fields.oktru).map((row) => row.id), key) : choose(head, code, key)
  }

  const moveTo = (key: string) => {
    setFocusKey(key)
    refs.current.get(key)?.focus()
  }

  // Подтвердить группу и перейти к следующей (после перечитывания группа уйдёт из вкладки).
  const confirmAndNext = (index: number) => {
    const group = groups[index]
    if (busy || !canApply(group)) return
    const next = groups[index + 1] ?? groups[index - 1]
    if (next) moveTo(next.key)
    void apply(group, `oktru-${group.rows[0].id}`)
  }

  // Выбранные флажками группы: сначала одним запросом предложенные, потом по одной — с другим вариантом.
  const applySelected = async () => {
    const ready = selected.filter(canApply)
    const same = ready.filter((group) => choice(group) === group.rows[0].fields.oktru)
    if (same.length > 0) await confirm(same.flatMap((group) => group.rows.filter((row) => row.fields.oktru).map((row) => row.id)), 'oktru-selected')
    for (const group of ready) if (!same.includes(group)) await choose(group.rows[0], choice(group), 'oktru-selected')
    setChecked(new Set())
    return ready
  }

  const sendSelected = async () => {
    const ids = (await applySelected()).flatMap((group) => group.rows.map((row) => row.id))
    if (ids.length > 0) await send(ids)
  }

  // Клавиши — только когда фокус в блоке и не в поле ввода или поповере (поповер в <body>, но событие всплывает сюда).
  // Enter и Пробел на кнопке и флажке — их обычное действие.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || !current) return
    if (target.closest('.popover') || target.matches('textarea, select, input:not([type="radio"], [type="checkbox"])')) return
    const index = groups.indexOf(current)
    const control = target.matches('button, a, input[type="checkbox"]')
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = groups[index + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) moveTo(next.key)
    } else if (/^[1-3]$/.test(event.key)) {
      const option = oktruOptions(current.rows[0])[Number(event.key) - 1]
      if (option && current.rows[0].oktruState !== 'pending') pick(current.key, option.code)
    } else if (event.key === 'Enter' && !control) confirmAndNext(index)
    else if (event.key === ' ' && !control) toggle(current.key)
    else return
    event.preventDefault()
  }

  if (groups.length === 0) return <EmptyState icon={<CheckIcon size={20} />} title="Все ОКТРУ подтверждены" text="Переходите к «Готовы к отправке»." />

  return <section className="card oc" aria-label="Проверка ОКТРУ" onKeyDown={onKeyDown}>
    <header className="oc-head">
      <div>
        <h2>{check.length} {plural(check.length, 'строка ждёт', 'строки ждут', 'строк ждут')} проверки: {groups.length} {plural(groups.length, 'группа', 'группы', 'групп')} одинаковых товаров</h2>
        <p>ИИ предложил ОКТРУ с низкой уверенностью. Выберите подходящий вариант. Он применится ко всем строкам группы.</p>
      </div>
      {proposed.length > 0 && <Button variant="secondary" disabled={busy} loading={running === 'oktru-all'}
        onClick={() => void confirm(proposed.map((row) => row.id), 'oktru-all')}>Подтвердить все предложенные: {proposed.length}</Button>}
    </header>

    <p className="oc-keys">
      Быстрая работа с клавиатуры:
      <span><kbd><ArrowUpIcon size={14} aria-hidden={false} role="img" aria-label="Вверх" /></kbd><kbd><ArrowDownIcon size={14} aria-hidden={false} role="img" aria-label="Вниз" /></kbd> группа</span>
      <span><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> вариант</span>
      <span><kbd>Enter</kbd> подтвердить и перейти дальше</span>
      <span><kbd>Пробел</kbd> выбрать</span>
    </p>

    {groups.map((group, index) => {
      const head = group.rows[0]
      const nums = rowNumbers(group.rows.map((row) => row.sourceRow))
      const name = russianName(head.source.name) || head.fields.name_ru
      const options = oktruOptions(head)
      const value = choice(group)
      const pending = head.oktruState === 'pending'
      const focused = group === current
      const proposal = options.find((item) => item.code === head.fields.oktru)
      const count = group.rows.length
      const key = `oktru-${head.id}`
      return <article key={group.key} tabIndex={-1} aria-label={`${name}, стр. ${nums}`} className={focused ? 'oc-group focused' : 'oc-group'}
        ref={(element) => { if (element) refs.current.set(group.key, element); else refs.current.delete(group.key) }}
        onFocus={() => setFocusKey(group.key)}>
        <div className="oc-info">
          <input type="checkbox" aria-label={`Выбрать группу, стр. ${nums}`} checked={checked.has(group.key)} onChange={() => toggle(group.key)} />
          <div>
            <h3 className="oc-name">{name} <span className="count">×{count}</span></h3>
            <p className="oc-rows">Стр. {nums}</p>
            <dl className="oc-meta">
              <dt>ТН ВЭД</dt><dd><code>{formatCode(head.fields.tnved)}</code></dd>
              <dt>В инвойсе</dt><dd>{head.source.name}</dd>
            </dl>
          </div>
        </div>

        <div className="oc-options">
          {pending ? <p className="oc-pending pulse">Подбор…</p>
            : options.length > 0 && <div className="oc-radios" role="radiogroup" aria-label={`ОКТРУ для стр. ${nums}`}>
              {options.map((item, i) => {
                const score = candidateScore(item)
                const on = item.code === value
                return <label key={item.code} className={on ? 'oc-option checked' : 'oc-option'} title={`${item.code} · ${candidateNote(item)}`}>
                  <kbd aria-hidden="true">{i + 1}</kbd>
                  <input type="radio" name={`oc-${head.id}`} checked={on} onChange={() => pick(group.key, item.code)} />
                  <span className="oc-option-name">{item.name}{item.code === head.fields.oktru && <span className="tag">{proposedLabel(item)}</span>}</span>
                  {score !== undefined && <span className="oc-score">
                    <span className={item.source === 'ai' ? 'oc-meter ai' : 'oc-meter'}><i style={{ width: `${score}%` }} /></span>{score}%
                  </span>}
                </label>
              })}
            </div>}
          {!pending && <OktruSearch label={options.length > 0 ? 'Найти другой ОКТРУ в справочнике' : 'Найти в справочнике'} disabled={busy}
            onChoose={(code) => void choose(head, code, key)} />}
        </div>

        <div className="oc-action">
          {/* Основная кнопка — только у группы в фокусе: одна зелёная на экран. */}
          <Button variant={focused ? 'primary' : 'secondary'} disabled={busy || !canApply(group)} loading={running === key} onClick={() => confirmAndNext(index)}>
            Подтвердить для {count} {plural(count, 'строки', 'строк', 'строк')}
          </Button>
          {value !== '' && value !== head.fields.oktru && <p className="oc-note">
            {!head.fields.oktru ? '' : proposal?.source === 'ai' ? 'Вы выбрали не тот вариант, что предложил ИИ. ' : 'Вы выбрали не предложенный вариант. '}
            Применится к стр. {nums}.
          </p>}
        </div>
      </article>
    })}

    {confirmedCount > 0 && <p className="oc-foot">
      <CheckIcon size={16} />ОКТРУ уже подтверждён у {confirmedCount} {plural(confirmedCount, 'строки', 'строк', 'строк')}.
      <Button variant="link" onClick={onShowConfirmed}>Показать</Button>
    </p>}

    {selected.length > 0 && <div className="oc-selection" role="group" aria-label="Выбранные группы">
      <span>{plural(selectedRows, 'Выбрана', 'Выбраны', 'Выбрано')} {selectedRows} {plural(selectedRows, 'строка', 'строки', 'строк')} ({selected.length} {plural(selected.length, 'группа', 'группы', 'групп')})</span>
      <Button variant="secondary" size="sm" disabled={busy || !selected.some(canApply)} loading={running === 'oktru-selected'} onClick={() => void applySelected()}>Подтвердить выбранные</Button>
      <Button variant="secondary" size="sm" disabled={busy || !selected.some(canApply)} onClick={() => void sendSelected()}>Отправить в НКТ</Button>
      <IconButton tone="ghost" size="sm" label="Снять выбор" onClick={() => setChecked(new Set())}><CloseIcon /></IconButton>
    </div>}
  </section>
}

// Поиск по всему справочнику ОКТРУ у ссылки: название — от трёх букв, код — с первых цифр. Enter выбирает первый найденный.
// ponytail: повторяет SearchPanel из OktruPicker.tsx (он не экспортирован) — вынести общий, когда будут править тот файл.
function OktruSearch({ label, disabled, onChoose }: { label: string; disabled: boolean; onChoose: (code: string) => void }) {
  const pop = usePopover()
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

  const close = () => { pop.close(); setQuery('') }
  const choose = (code: string) => { close(); onChoose(code) }
  const status = error || (!enough ? 'Введите название (от 3 букв) или начало кода' : loading ? 'Ищу…' : items.length === 0 ? NOTHING_FOUND_SHORT : '')

  return <>
    <button ref={pop.anchor} type="button" className="button-link oc-find" disabled={disabled} aria-haspopup="dialog" aria-expanded={pop.open}
      onClick={() => pop.open ? close() : pop.setOpen(true)}><SearchIcon size={14} />{label}</button>
    <Popover anchor={pop.anchor} open={pop.open} onClose={close} width={400} role="dialog" label="Поиск по справочнику ОКТРУ" className="oc-search">
      <SearchField autoFocus value={query} onChange={setQuery} placeholder="Название или код ОКТРУ" label="Поиск ОКТРУ"
        // Esc поля поиска до общего стека не доходит (SearchField гасит его) — закрываем сами.
        onKeyDown={(event) => { if (event.key === 'Enter' && items[0]) choose(items[0].code); if (event.key === 'Escape') { close(); pop.anchor.current?.focus() } }} />
      {status ? <p className={error ? 'oc-search-status error' : 'oc-search-status'}>{status}</p>
        : <ul role="listbox" aria-label="Найденные категории">{items.map((item) => <li key={item.code}>
          <button type="button" role="option" aria-selected={false} className="menu-item" onClick={() => choose(item.code)}>
            <span>{item.name}</span><code>{item.code}</code>
          </button>
        </li>)}</ul>}
    </Popover>
  </>
}
