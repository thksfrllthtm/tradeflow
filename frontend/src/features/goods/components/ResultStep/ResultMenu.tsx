import { MoreIcon } from '@/shared/components/icons'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'

type Props = {
  loading: boolean
  allColumns: boolean
  // «С ВТО (ставки РК)»: пошлина по ставкам РК по ВТО; смета пересчитывается.
  wto: boolean
  onCompare: () => void
  onAllColumns: (value: boolean) => void
  onWto: (value: boolean) => void
}

// Меню «⋯» — проверки, расчёт и вид; подбор и откат цен — в стрелке кнопки «Подобрать цены ИИ».
export function ResultMenu({ loading, allColumns, wto, onCompare, onAllColumns, onWto }: Props) {
  const menu = usePopover()
  return <>
    <button type="button" ref={menu.anchor} className="icon-button" onClick={menu.toggle} data-tip="Ещё действия" aria-label="Ещё действия" aria-haspopup="menu" aria-expanded={menu.open}>
      <MoreIcon />
    </button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" width={310} label="Ещё действия">
      <p className="menu-label">Проверки</p>
      <MenuItem onClick={onCompare} disabled={loading} title="Сравнить инвойс и СУР: итоги и каждая строка рядом">Сравнить с СУР</MenuItem>
      <hr />
      <p className="menu-label">Расчёт</p>
      <label className="menu-item" title="Пошлина по ставкам РК по ВТО; итог показывается и без ВТО"><input type="checkbox" checked={wto} disabled={loading} onChange={(event) => { onWto(event.target.checked); menu.close() }} />С ВТО (ставки РК)</label>
      <hr />
      <p className="menu-label">Вид</p>
      <label className="menu-item"><input type="checkbox" checked={allColumns} onChange={(event) => { onAllColumns(event.target.checked); menu.close() }} />Показать все колонки</label>
    </Menu>
  </>
}
