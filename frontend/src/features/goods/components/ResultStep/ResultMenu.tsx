import { MoreIcon } from '@/shared/components/icons'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'

type Props = {
  loading: boolean
  allColumns: boolean
  onCompare: () => void
  onAllColumns: (value: boolean) => void
}

// Меню «⋯» — проверки и вид; подбор и откат цен — в стрелке кнопки «Подобрать цены ИИ».
export function ResultMenu({ loading, allColumns, onCompare, onAllColumns }: Props) {
  const menu = usePopover()
  return <>
    <button type="button" ref={menu.anchor} className="icon-button" onClick={menu.toggle} data-tip="Ещё действия" aria-label="Ещё действия" aria-haspopup="menu" aria-expanded={menu.open}>
      <MoreIcon />
    </button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" width={310} label="Ещё действия">
      <p className="menu-label">Проверки</p>
      <MenuItem onClick={onCompare} disabled={loading} title="Сравнить инвойс и СУР: итоги и каждая строка рядом">Сравнить с СУР</MenuItem>
      <hr />
      <p className="menu-label">Вид</p>
      <label className="menu-item"><input type="checkbox" checked={allColumns} onChange={(event) => { onAllColumns(event.target.checked); menu.close() }} />Показать все колонки</label>
    </Menu>
  </>
}
