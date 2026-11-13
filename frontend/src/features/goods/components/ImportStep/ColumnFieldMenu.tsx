import { ReactNode, RefObject, useState } from 'react'
import { ChevronDownIcon } from '@/shared/components/icons'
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

// «Данные» (data1…data5) — одним пунктом со своим списком внутри: свойства товара (материал, модель, назначение…),
// которые уходят ИИ при подборе кода с подписью из заголовка колонки.
const DATA = /^data\d+$/
const dataLabel: Record<string, string> = { data1: 'Первое', data2: 'Второе', data3: 'Третье', data4: 'Четвёртое', data5: 'Пятое' }
const dataHint = 'Свойства товара из этой колонки (материал, модель, назначение…) получит ИИ при подборе кода'

// Список «что в этой колонке» под заголовком колонки файла (лист «Как в Excel»). Закрывается щелчком мимо и Esc;
// щелчок по заголовку колонки переключает список (его обработчик — в ExcelPreview).
export function ColumnFieldMenu({ anchor, fields, chosen, holder, onChoose, onClose }: Props) {
  // Список «Данные» открыт сразу, если колонке уже назначено одно из них.
  const [dataOpen, setDataOpen] = useState(DATA.test(chosen))
  const data = fields.filter((field) => DATA.test(field.value))

  function option(field: ColumnField, label: ReactNode, title?: string) {
    const other = holder(field.value)
    return <button key={field.value} type="button" role="option" aria-selected={chosen === field.value} className={chosen === field.value ? 'menu-item active' : 'menu-item'} onClick={() => onChoose(field.value)} title={title}>
      <span>{label}</span>{other && <small>сейчас: {other}</small>}
    </button>
  }

  return <Popover anchor={anchor.cell} open onClose={onClose} role="listbox" label={`Что в колонке «${anchor.header}»`} className="xp-menu">
    <div className="xp-menu-head">{anchor.header}</div>
    <button type="button" role="option" aria-selected={!chosen} className={!chosen ? 'menu-item active' : 'menu-item'} onClick={() => onChoose('')}>Не использовать</button>
    {fields.map((field) => {
      if (!DATA.test(field.value)) return option(field, field.label)
      if (field !== data[0]) return null
      const inGroup = DATA.test(chosen)
      return <div key="data" className="xp-menu-names">
        <button type="button" className={inGroup ? 'menu-item xp-menu-group has-chosen' : 'menu-item xp-menu-group'} aria-expanded={dataOpen} onClick={() => setDataOpen((open) => !open)} title={dataHint}>
          <span>Данные</span>
          <ChevronDownIcon size={14} />
        </button>
        {dataOpen && <div className="xp-menu-sub" role="group" aria-label="Данные">
          {data.map((field) => option(field, dataLabel[field.value] ?? field.label, dataHint))}
        </div>}
      </div>
    })}
  </Popover>
}
