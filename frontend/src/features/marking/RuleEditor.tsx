import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { CheckIcon } from '@/shared/components/icons'
import { MarkingRow } from './markingApi'
import { RuleChoice, SizeLine, badCode, badSize, filledLines, missingLines } from './ruleFill'

// Готовые значения из правила под полем: щелчок сразу ставит значение.
export function RuleChoices({ choices, current, onPick }: { choices: RuleChoice[]; current: string; onPick: (value: string) => void }) {
  return <div className="mk-pop-list mk-pop-rules" role="group" aria-label="Из правила">
    {choices.map(({ value, detail }) => <button key={value} type="button" aria-pressed={value === current || undefined}
      className={value === current ? 'menu-item active' : 'menu-item'} onClick={() => onPick(value)}>
      <span className="mk-pop-rule-text"><span>{value}</span>{detail && <small>{detail}</small>}</span>
      {value === current && <CheckIcon size={16} />}
    </button>)}
  </div>
}

// ТН ВЭД: строки «размер — код», ниже «Добавить размер». rows — подпись строк в шапке; targets — строки таблицы, когда их
// несколько: размеры, которых нет в окошке, «Сохранить» добавит строками. onClear — всё стёрли (нет — не сохранить).
export function SizeLinesEditor({ rows, initial, targets, query, onSave, onClear }: {
  rows: string
  initial: SizeLine[]
  targets: MarkingRow[]
  query?: string
  onSave: (lines: SizeLine[]) => void
  onClear?: () => void
}) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  // Окошко открывается на первом пустом коде; открыто печатным символом — он его и начинает (все стоят — первый заново).
  const [first] = useState(() => Math.max(initial.findIndex(({ code }) => !code), 0))
  const [lines, setLines] = useState(() => query === undefined ? initial : initial.map((line, index) => index === first ? { ...line, code: query } : line))
  // «Сохранить» нажали, а заполнено не всё: предупреждение до следующей правки.
  const [missed, setMissed] = useState(false)
  // Поле, куда поставить фокус после перерисовки (номер среди полей: размер и код каждой строки по очереди).
  const focus = useRef<number | null>(null)
  useLayoutEffect(() => {
    // Высота окошка сменилась — Popover размещает его заново (как у CellHint).
    box.current?.dispatchEvent(new Event('scroll'))
    if (focus.current !== null) box.current?.querySelectorAll('input')[focus.current]?.focus()
    focus.current = null
  }, [lines.length, missed])
  const edit = (index: number, change: Partial<SizeLine>) => { setLines((now) => now.map((line, i) => i === index ? { ...line, ...change } : line)); setMissed(false) }
  function add() {
    focus.current = lines.length * 2
    setLines([...lines, { size: '', code: '' }]); setMissed(false)
  }
  function save() {
    const ready = filledLines(lines)
    if (ready.length === 0 && onClear) { onClear(); return }
    const bad = lines.findIndex((line) => (ready.length === 0 || line.size.trim() || line.code.trim()) && (badSize(line) || badCode(line)))
    if (bad >= 0) {
      setMissed(true)
      box.current?.querySelectorAll('input')[bad * 2 + (badSize(lines[bad]) ? 0 : 1)]?.focus()
      return
    }
    const missing = missingLines(targets, ready)
    if (missing.length > 0) {
      focus.current = ready.length * 2 + 1
      setLines([...ready, ...missing]); setMissed(true)
      return
    }
    onSave(ready)
  }
  const field = (index: number, key: keyof SizeLine, label: string) => <input className={`mk-pop-line-${key}`} aria-label={`${label} ${index + 1}, ${rows.toLowerCase()}`}
    aria-describedby={missed ? `${id}-hint` : undefined} autoComplete="off" inputMode={key === 'code' ? 'numeric' : undefined} placeholder={key === 'code' ? '10 цифр' : 'Размер'}
    autoFocus={key === 'code' && index === first} value={lines[index][key]} onChange={(event) => edit(index, { [key]: event.target.value })}
    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); save() } }} />
  return <div ref={box} className="mk-pop-lines">
    {lines.map((_, index) => <div key={index} className="mk-pop-text">
      {field(index, 'size', 'Размер')}
      {field(index, 'code', 'Код')}
      {index === lines.length - 1 && <Button onClick={save}>Сохранить</Button>}
    </div>)}
    {missed && <span id={`${id}-hint`} className="mk-pop-qty warn">Нужны размер и код из 10 цифр</span>}
    <button type="button" className="button-link" onClick={add}>+ Добавить размер</button>
  </div>
}
