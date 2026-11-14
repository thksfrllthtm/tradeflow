import { ReactNode, RefObject, useRef, useState } from 'react'
import { ChevronRightIcon } from '@/shared/components/icons'
import { Popover } from '@/shared/components/Popover/Popover'
import './ColumnFieldMenu.css'

export type ColumnField = { value: string; label: string }
// Заголовок колонки файла, под которым открыт список (ячейка шапки листа).
export type ColumnMenuAnchor = { header: string; cell: RefObject<HTMLElement | null> }

type Props = {
  anchor: ColumnMenuAnchor
  fields: ColumnField[]
  chosen: string
  // Колонка, у которой поле уже назначено: выбор здесь переносит его сюда.
  holder: (field: string) => string | undefined
  onChoose: (field: string) => void
  onClose: () => void
}

// Редкие поля — пунктом со стрелкой: их список открывается справа при наведении (и по нажатию — с тачпада
// и клавиатуры). Остальные поля — сразу в списке.
type Group = { key: string; label: string; hint: string; has: (field: string) => boolean; labels?: Record<string, string> }
const GROUPS: Group[] = [
  { key: 'brand', label: 'Марка и модель', hint: 'По марке и модели подбор цен различает товары одного кода', has: (field) => field === 'brand' || field === 'model' },
  {
    key: 'data', label: 'Данные', hint: 'Свойства товара из этой колонки (материал, модель, назначение…) получит ИИ при подборе кода',
    has: (field) => /^data\d+$/.test(field), labels: { data1: 'Первое', data2: 'Второе', data3: 'Третье', data4: 'Четвёртое', data5: 'Пятое' },
  },
]
const groupOf = (field: string) => GROUPS.find((group) => group.has(field))

// Список «что в этой колонке» под заголовком колонки файла (лист «Как в Excel»). Закрывается щелчком мимо и Esc;
// щелчок по заголовку колонки переключает список (его обработчик — в ExcelPreview).
export function ColumnFieldMenu({ anchor, fields, chosen, holder, onChoose, onClose }: Props) {
  const [open, setOpen] = useState<string | null>(null)
  const groupRefs = useRef<Record<string, RefObject<HTMLButtonElement | null>>>(Object.fromEntries(GROUPS.map((group) => [group.key, { current: null }])))

  function option(field: ColumnField, label: ReactNode, title?: string, onHover?: () => void) {
    const other = holder(field.value)
    return <button key={field.value} type="button" role="option" aria-selected={chosen === field.value} className={chosen === field.value ? 'menu-item active' : 'menu-item'} onClick={() => onChoose(field.value)} onMouseEnter={onHover} title={title}>
      <span>{label}</span>{other && <small>сейчас: {other}</small>}
    </button>
  }

  const closeGroup = () => setOpen(null)
  return <Popover anchor={anchor.cell} open onClose={onClose} role="listbox" label={`Что в колонке «${anchor.header}»`} className="xp-menu">
    <div className="xp-menu-head">{anchor.header}</div>
    <button type="button" role="option" aria-selected={!chosen} className={!chosen ? 'menu-item active' : 'menu-item'} onClick={() => onChoose('')} onMouseEnter={closeGroup}>Не использовать</button>
    {fields.filter((field) => !groupOf(field.value)).map((field) => option(field, field.label, undefined, closeGroup))}
    {GROUPS.map((group) => {
      const members = fields.filter((field) => group.has(field.value))
      if (members.length === 0) return null
      const ref = groupRefs.current[group.key]
      return <div key={group.key}>
        <button ref={ref} type="button" className={group.has(chosen) ? 'menu-item xp-menu-group has-chosen' : 'menu-item xp-menu-group'} aria-haspopup="listbox" aria-expanded={open === group.key}
          onMouseEnter={() => setOpen(group.key)} onClick={() => setOpen((current) => current === group.key ? null : group.key)} title={group.hint}>
          <span>{group.label}</span>
          <ChevronRightIcon size={14} />
        </button>
        <Popover anchor={ref} open={open === group.key} onClose={closeGroup} side="right" role="listbox" label={group.label} className="xp-menu">
          {members.map((field) => option(field, group.labels?.[field.value] ?? field.label, group.hint))}
        </Popover>
      </div>
    })}
  </Popover>
}
