import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { CheckIcon, SaveIcon } from '@/shared/components/icons'
import { MarkingRow } from './markingApi'
import { RuleChoice, SizeLine, badSize, filledLines, lineError, missingLines } from './ruleFill'

// Готовые значения из правила под полем: щелчок сразу ставит значение.
export function RuleChoices({ choices, current, onPick }: { choices: RuleChoice[]; current: string; onPick: (value: string) => void }) {
  return <>
    <p className="mk-pop-help" aria-hidden="true">Или выберите готовое</p>
    <div className="mk-pop-rules" role="group" aria-label="Из правила">
      {choices.map(({ value, detail }) => <button key={value} type="button" aria-pressed={value === current || undefined}
        className={value === current ? 'menu-item active' : 'menu-item'} onClick={() => onPick(value)}>
        <span className="mk-pop-rule-text"><span>{value}</span>{detail && <small>{detail}</small>}</span>
        {value === current && <CheckIcon size={16} />}
      </button>)}
    </div>
  </>
}

// ТН ВЭД: что писать, под подписями — строки «размер — код», ниже «Добавить размер» и «Сохранить». rows — подпись строк в шапке; targets — строки таблицы, когда их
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
  // «Сохранить» нажали, а заполнено не всё: номер строки, которую исправить, — до следующей правки.
  const [bad, setBad] = useState(-1)
  const badKey = bad >= 0 && badSize(lines[bad]) ? 'size' : 'code'
  // Поле, куда поставить фокус после перерисовки (номер среди полей: размер и код каждой строки по очереди).
  const focus = useRef<number | null>(null)
  useLayoutEffect(() => {
    // Высота окошка сменилась — Popover размещает его заново (как у CellHint).
    box.current?.dispatchEvent(new Event('scroll'))
    if (focus.current !== null) box.current?.querySelectorAll('input')[focus.current]?.focus()
    focus.current = null
  }, [lines.length, bad])
  const edit = (index: number, change: Partial<SizeLine>) => { setLines((now) => now.map((line, i) => i === index ? { ...line, ...change } : line)); setBad(-1) }
  function add() {
    focus.current = lines.length * 2
    setLines([...lines, { size: '', code: '' }]); setBad(-1)
  }
  function save() {
    const ready = filledLines(lines)
    if (ready.length === 0 && onClear) { onClear(); return }
    const wrong = lines.findIndex((line) => (ready.length === 0 || line.size.trim() || line.code.trim()) && lineError(line))
    if (wrong >= 0) {
      setBad(wrong)
      box.current?.querySelectorAll('input')[wrong * 2 + (badSize(lines[wrong]) ? 0 : 1)]?.focus()
      return
    }
    const missing = missingLines(targets, ready)
    if (missing.length > 0) {
      focus.current = ready.length * 2 + 1
      setLines([...ready, ...missing]); setBad(ready.length)
      return
    }
    onSave(ready)
  }
  const field = (index: number, key: keyof SizeLine, label: string) => <input className={`mk-pop-line-${key}`} aria-label={`${label} ${index + 1}, ${rows.toLowerCase()}`}
    aria-describedby={index === bad && key === badKey ? `${id}-error` : `${id}-hint`} aria-invalid={index === bad && key === badKey || undefined} autoComplete="off" inputMode={key === 'code' ? 'numeric' : undefined} placeholder={key === 'code' ? 'Например, 6403911600' : '37 или 38–39'}
    autoFocus={key === 'code' && index === first} value={lines[index][key]} onChange={(event) => edit(index, { [key]: event.target.value })}
    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); save() } }} />
  return <div ref={box} className="mk-pop-lines">
    <p id={`${id}-hint`} className="mk-pop-help">Впишите код ТН ВЭД для каждого размера: 10 цифр, без точек</p>
    <div className="mk-pop-text mk-pop-line-titles" aria-hidden="true"><span className="mk-pop-line-size">Размер</span><span>Код ТН ВЭД</span></div>
    <div className="mk-pop-line-rows">
      {lines.map((_, index) => <div key={index} className="mk-pop-text">
        {field(index, 'size', 'Размер')}
        {field(index, 'code', 'Код')}
      </div>)}
    </div>
    {bad >= 0 && <span id={`${id}-error`} role="alert" className="field-error">{lineError(lines[bad])}</span>}
    <div className="mk-pop-line-acts">
      <button type="button" className="button-link" onClick={add}>+ Добавить размер</button>
      <Button icon={<SaveIcon />} onClick={save}>Сохранить</Button>
    </div>
  </div>
}
